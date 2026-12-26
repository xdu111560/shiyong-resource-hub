'use strict';

const aliases = [
  ['流程图','画流程图','绘制流程图','流程图制作'],
  ['文件传输','传文件','传输文件','文件互传','局域网传输'],
  ['视频剪辑','剪视频','剪辑视频','视频编辑'],
  ['Google Chrome','谷歌浏览器','谷歌','Chrome浏览器','chrome'],
  ['语音合成','AI配音','AI 配音','文字转语音','TTS','语音生成'],
  ['本地大模型','本地模型','本地 AI','Ollama'],
  ['画图','绘图','白板'],
  ['游戏平台','游戏商店','游戏启动器'],
];
const groups = new Map(aliases.flatMap(group=>group.map(term=>[term.toLowerCase(),group])));
const topics = new Map([
  ['ai', ['AI 与本地模型', 'Ollama', 'Chatbox', 'Jan', 'Cherry Studio', 'Hugging Face', '魔搭', 'VoiceStudio', 'HuggingFace', 'Upscayl', 'Claude Desktop', 'ChatGPT', 'DeepSeek Harness', 'SkillsMP', 'WorkBuddy', 'CC Switch', 'MotionSites', '本地AI', '本地大模型', 'AI助手', 'AI模型', 'AI客户端', 'AI编程']],
  ['diagram', ['画图与设计', 'Excalidraw', 'diagrams.net', 'Figma', 'Uiverse', 'React Bits', 'Blender', 'Krita', 'Pixelorama', 'darktable', 'ImageGlass', 'Magpie', 'Graphite', 'Flameshot', 'FreeCAD', 'Penpot', 'AFFiNE', '流程图', '白板', '矢量绘图', '3D建模']],
  ['dev', ['开发工具箱', 'GitHub', 'Anaconda', 'Termux', 'Pydroid', 'VS Code', 'Visual Studio Code', 'Zed', 'Notepad++', 'PyCharm', 'DevToys', 'Bruno', 'DBeaver', 'Tabby', 'Lazygit', 'Windows Terminal', 'CC Switch', 'DeepSeek Harness']],
  ['play', ['游戏与模组', 'Steam', 'Epic Games Launcher', 'Phira', 'Wand', 'Watt Toolkit', 'OBS Studio', 'Magpie']],
]);
const topicCategories = new Map([
  ['diagram', ['design']],
  ['dev', ['development']],
  ['play', ['gaming']],
]);
const terms = q => groups.get(q.toLowerCase()) || [q];
// No arbitrary query strings or visitor identifiers in statistics.
const vocabulary = new Map([...aliases.flat(), ...[...topics.values()].flatMap(t=>t.slice(1)),
  'PDF','翻译','录屏','截图','压缩','笔记','网盘','去水印','音乐','壁纸','下载器','修图','OCR','思维导图','格式转换','远程桌面','解压','浏览器'].map(t=>[t.toLowerCase(),t]));
const misses = new Map();
const started = new Date().toISOString();
function recordMiss(q) {
  const label = vocabulary.get(q.trim().toLowerCase()) || '其他（不记录原文）';
  misses.set(label, (misses.get(label)||0)+1);
}
function stats() {
  return {started, rows:[...misses].sort((a,b)=>b[1]-a[1])};
}
module.exports={terms,topics,topicCategories,recordMiss,stats};
