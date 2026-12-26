'use strict';

/**
 * 零依赖邮件发送模块：支持 Resend HTTPS API 与标准 SMTP（TLS 465 / STARTTLS 587）。
 *
 * 环境变量：
 * - 方式一（Resend）：RESEND_API_KEY + MAIL_FROM（例如 "拾用 <noreply@shiyong.cyou>"）
 * - 方式二（SMTP）：SMTP_HOST + SMTP_PORT（默认 465）+ SMTP_USER + SMTP_PASS + 可选 MAIL_FROM / SMTP_SECURE
 *
 * 测试钩子：测试环境下可通过 setTransportForTest(fn) 拦截外发邮件，不触网。
 */

const net = require('node:net');
const tls = require('node:tls');

let customTransport = null;

function env(name) {
  return String(process.env[name] || '').trim();
}

function getChannel() {
  if (customTransport) return 'custom';
  if (env('RESEND_API_KEY')) return 'resend';
  if (env('SMTP_HOST') && env('SMTP_USER') && env('SMTP_PASS')) return 'smtp';
  return '';
}

function isConfigured() {
  return Boolean(getChannel());
}

function extractEmailAddress(raw) {
  const match = /<([^>]+)>/.exec(String(raw || ''));
  return (match ? match[1] : String(raw || '')).trim();
}

function encodeMimeWord(text) {
  return '=?UTF-8?B?' + Buffer.from(String(text || ''), 'utf8').toString('base64') + '?=';
}

function formatFromHeader(rawFrom, fallbackAddr) {
  const value = String(rawFrom || '').trim() || fallbackAddr;
  const match = /^(.*?)<([^>]+)>$/.exec(value);
  if (!match) return `<${value}>`;
  const name = match[1].trim().replace(/^["']|["']$/g, '');
  const addr = match[2].trim();
  return name ? `${encodeMimeWord(name)} <${addr}>` : `<${addr}>`;
}

async function sendViaResend({ to, subject, text, html }) {
  const apiKey = env('RESEND_API_KEY');
  const from = env('MAIL_FROM') || '拾用 <noreply@shiyong.cyou>';
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ from, to: [to], subject, text, html }),
  });
  if (!res.ok) {
    throw new Error(`Resend HTTP ${res.status}`);
  }
}

function createSmtpReader(socket) {
  let buf = '';
  const waiters = [];
  let closedErr = null;

  function flush() {
    while (waiters.length) {
      const lines = buf.split('\r\n');
      let consumedLen = 0;
      let complete = null;
      const collected = [];
      for (let i = 0; i < lines.length - 1; i += 1) {
        const line = lines[i];
        consumedLen += line.length + 2;
        collected.push(line);
        if (/^\d{3} /.test(line)) {
          complete = { code: Number(line.slice(0, 3)), lines: collected };
          break;
        }
      }
      if (!complete) break;
      buf = buf.slice(consumedLen);
      waiters.shift().resolve(complete);
    }
  }

  socket.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    if (buf.length > 65536) {
      socket.destroy(new Error('SMTP response overflow'));
      return;
    }
    flush();
  });
  const onFail = (err) => {
    closedErr = err || new Error('SMTP connection closed');
    while (waiters.length) waiters.shift().reject(closedErr);
  };
  socket.on('error', onFail);
  socket.on('close', () => onFail(new Error('SMTP connection closed')));

  return {
    next() {
      if (closedErr) return Promise.reject(closedErr);
      return new Promise((resolve, reject) => {
        waiters.push({ resolve, reject });
        flush();
      });
    },
  };
}

async function sendViaSmtp({ to, subject, text }) {
  const host = env('SMTP_HOST');
  const port = Number.parseInt(env('SMTP_PORT') || '465', 10) || 465;
  const user = env('SMTP_USER');
  const pass = env('SMTP_PASS');
  const secureEnv = env('SMTP_SECURE').toLowerCase();
  const implicitTls = secureEnv ? secureEnv === 'true' || secureEnv === '1' : port === 465;
  const fromRaw = env('MAIL_FROM') || `拾用 <${user}>`;
  const fromAddr = extractEmailAddress(fromRaw) || user;

  let socket = implicitTls
    ? tls.connect({ host, port, servername: host, rejectUnauthorized: true })
    : net.connect({ host, port });

  socket.setTimeout(15000, () => socket.destroy(new Error('SMTP timeout')));

  await new Promise((resolve, reject) => {
    socket.once(implicitTls ? 'secureConnect' : 'connect', resolve);
    socket.once('error', reject);
  });

  let reader = createSmtpReader(socket);
  const expect = async (allowedCodes) => {
    const res = await reader.next();
    if (!allowedCodes.includes(res.code)) {
      throw new Error(`SMTP ${res.code}`);
    }
    return res;
  };
  const cmd = async (line, allowedCodes) => {
    socket.write(line + '\r\n');
    return expect(allowedCodes);
  };

  try {
    await expect([220]);
    const ehlo = await cmd('EHLO shiyong.cyou', [250]);
    const caps = ehlo.lines.join('\n').toUpperCase();

    if (!implicitTls && caps.includes('STARTTLS')) {
      await cmd('STARTTLS', [220]);
      socket.removeAllListeners('data');
      socket.removeAllListeners('error');
      socket.removeAllListeners('close');
      socket = tls.connect({ socket, servername: host, rejectUnauthorized: true });
      socket.setTimeout(15000, () => socket.destroy(new Error('SMTP TLS timeout')));
      await new Promise((resolve, reject) => {
        socket.once('secureConnect', resolve);
        socket.once('error', reject);
      });
      reader = createSmtpReader(socket);
      await cmd('EHLO shiyong.cyou', [250]);
    }

    // AUTH LOGIN is supported universally by QQ, 163, Aliyun DirectMail, Gmail, Outlook
    await cmd('AUTH LOGIN', [334]);
    await cmd(Buffer.from(user, 'utf8').toString('base64'), [334]);
    await cmd(Buffer.from(pass, 'utf8').toString('base64'), [235]);

    await cmd(`MAIL FROM:<${fromAddr}>`, [250]);
    await cmd(`RCPT TO:<${to}>`, [250, 251]);
    await cmd('DATA', [354]);

    const bodyBase64 = Buffer.from(text, 'utf8').toString('base64').replace(/.{1,76}/g, '$&\r\n');
    const message = [
      `From: ${formatFromHeader(fromRaw, fromAddr)}`,
      `To: <${to}>`,
      `Subject: ${encodeMimeWord(subject)}`,
      `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      bodyBase64,
      '.',
    ].join('\r\n');

    socket.write(message + '\r\n');
    await expect([250]);
    try {
      await cmd('QUIT', [221, 250]);
    } catch {
      /* ignore quit errors */
    }
  } finally {
    socket.destroy();
  }
}

async function sendVerificationCode({ to, code, purpose }) {
  const action = purpose === 'bind' ? '绑定邮箱' : '登录拾用';
  const subject = `【拾用】你的${action}验证码：${code}`;
  const text = [
    `你好，你正在${action}（shiyong.cyou）。`,
    '',
    `本次验证码为：${code}`,
    '',
    '验证码 10 分钟内有效，单次使用后立即失效。',
    '如果不是你本人操作，请忽略此邮件，切勿将验证码告知他人。',
  ].join('\n');
  const html = `<div style="font-family:sans-serif;line-height:1.7;color:#111827">
    <p>你好，你正在<strong>${action}</strong>（shiyong.cyou）。</p>
    <p style="font-size:26px;font-weight:700;letter-spacing:6px;color:#1d4ed8;margin:16px 0">${code}</p>
    <p style="color:#4b5563;font-size:13px">验证码 10 分钟内有效，单次使用后立即失效。如非本人操作，请忽略此邮件。</p>
  </div>`;

  const channel = getChannel();
  if (channel === 'custom') {
    await customTransport({ to, code, purpose, subject, text, html });
    return;
  }
  if (channel === 'resend') {
    await sendViaResend({ to, subject, text, html });
    return;
  }
  if (channel === 'smtp') {
    await sendViaSmtp({ to, subject, text });
    return;
  }
  throw new Error('MAIL_NOT_CONFIGURED');
}

function setTransportForTest(fn) {
  customTransport = typeof fn === 'function' ? fn : null;
}

module.exports = {
  isConfigured,
  getChannel,
  sendVerificationCode,
  setTransportForTest,
};
