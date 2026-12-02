/**
 * 新身份首次欢迎的中央 3D 卡片岛（第十二轮 W3）。
 *
 * - 使用真实安装的 Aceternity 组件：
 *   npx shadcn@latest add @aceternity/3d-card-demo  → src/components/3d-card-demo.tsx
 *   该 demo 本身依赖 src/components/ui/3d-card.tsx（CardContainer / CardBody / CardItem）。
 *   我们直接复用所安装的 CardContainer/CardBody/CardItem，只为「轻微倾斜」给
 *   CardContainer 增加了一个可选的 rotateFactor 参数（默认 25 = 组件原行为）。
 * - 头像 / Logo / 昵称 / 按钮通过不同 translateZ（20 / 35 / 45）产生分层。
 * - 仅在欢迎条件成立时由 /assets/welcome.js 动态 import 本入口，
 *   不会进入首页或后台的默认加载路径。
 */
import { createRoot, type Root } from "react-dom/client";
import { CardBody, CardContainer, CardItem } from "@/components/ui/3d-card";

export type WelcomeMountOptions = {
  nickname: string;
  avatarUrl: string;
  logoUrl: string;
  greeting: string;
  tagline: string;
  ctaLabel: string;
  onClose: () => void;
};

/** 原版 Uiverse 弯箭头 SVG path（vinodjangid07/curly-crab-71，原样使用）。 */
const ARROW_PATH =
  "M10 7.519l-.939-.344h0l.939.344zm14.386-1.205l-.981-.192.981.192zm1.276 5.509l.537.843.148-.094.107-.139-.792-.611zm4.819-4.304l-.385-.923h0l.385.923zm7.227.707a1 1 0 0 0 0-1.414L31.343.448a1 1 0 0 0-1.414 0 1 1 0 0 0 0 1.414l5.657 5.657-5.657 5.657a1 1 0 0 0 1.414 1.414l6.364-6.364zM1 7.519l.554.833.029-.019.094-.061.361-.23 1.277-.77c1.054-.609 2.397-1.32 3.629-1.787.617-.234 1.17-.392 1.623-.455.477-.066.707-.008.788.034.025.013.031.021.039.034a.56.56 0 0 1 .058.235c.029.327-.047.906-.39 1.842l1.878.689c.383-1.044.571-1.949.505-2.705-.072-.815-.45-1.493-1.16-1.865-.627-.329-1.358-.332-1.993-.244-.659.092-1.367.305-2.056.566-1.381.523-2.833 1.297-3.921 1.925l-1.341.808-.385.245-.104.068-.028.018c-.011.007-.011.007.543.84zm8.061-.344c-.198.54-.328 1.038-.36 1.484-.032.441.024.94.325 1.364.319.45.786.64 1.21.697.403.054.824-.001 1.21-.09.775-.179 1.694-.566 2.633-1.014l3.023-1.554c2.115-1.122 4.107-2.168 5.476-2.524.329-.086.573-.117.742-.115s.195.038.161.014c-.15-.105.085-.139-.076.685l1.963.384c.192-.98.152-2.083-.74-2.707-.405-.283-.868-.37-1.28-.376s-.849.069-1.274.179c-1.65.43-3.888 1.621-5.909 2.693l-2.948 1.517c-.92.439-1.673.743-2.221.87-.276.064-.429.065-.492.057-.043-.006.066.003.155.127.07.099.024.131.038-.063.014-.187.078-.49.243-.94l-1.878-.689zm14.343-1.053c-.361 1.844-.474 3.185-.413 4.161.059.95.294 1.72.811 2.215.567.544 1.242.546 1.664.459a2.34 2.34 0 0 0 .502-.167l.15-.076.049-.028.018-.011c.013-.008.013-.008-.524-.852l-.536-.844.019-.012c-.038.018-.064.027-.084.032-.037.008.053-.013.125.056.021.02-.151-.135-.198-.895-.046-.734.034-1.887.38-3.652l-1.963-.384zm2.257 5.701l.791.611.024-.031.08-.101.311-.377 1.093-1.213c.922-.954 2.005-1.894 2.904-2.27l-.771-1.846c-1.31.547-2.637 1.758-3.572 2.725l-1.184 1.314-.341.414-.093.117-.025.032c-.01.013-.01.013.781.624zm5.204-3.381c.989-.413 1.791-.42 2.697-.307.871.108 2.083.385 3.437.385v-2c-1.197 0-2.041-.226-3.19-.369-1.114-.139-2.297-.146-3.715.447l.771 1.846z";

function WelcomeCard({ nickname, avatarUrl, logoUrl, greeting, tagline, ctaLabel, onClose }: WelcomeMountOptions) {
  return (
    <CardContainer
      className="sy-welcome-card-rotor"
      containerClassName="sy-welcome-card-persp"
      rotateFactor={50}
    >
      <CardBody className="sy-welcome-card">
        <CardItem translateZ={20} className="sy-welcome-brand">
          <img src={logoUrl} alt="" width={28} height={28} className="sy-welcome-logo" />
          <span className="sy-welcome-brand-name">拾用</span>
        </CardItem>

        <CardItem translateZ={35} className="sy-welcome-avatar">
          <img src={avatarUrl} alt="" width={96} height={96} />
        </CardItem>

        <CardItem translateZ={45} className="sy-welcome-name">
          {nickname}
        </CardItem>

        <CardItem translateZ={40} className="sy-welcome-title">
          {greeting}
        </CardItem>

        <CardItem translateZ={30} className="sy-welcome-sub">
          {tagline}
        </CardItem>

        <CardItem translateZ={45} className="sy-welcome-cta-wrap">
          <button type="button" className="sy-welcome-cta" onClick={onClose}>
            <span className="sy-welcome-cta-text">{ctaLabel}</span>
            <span className="sy-welcome-cta-svg" aria-hidden="true">
              <svg xmlns="http://www.w3.org/2000/svg" width="50" height="20" viewBox="0 0 38 15" fill="none">
                <path fill="currentColor" d={ARROW_PATH} />
              </svg>
            </span>
          </button>
        </CardItem>
      </CardBody>
    </CardContainer>
  );
}

let root: Root | null = null;

/**
 * 把 React 卡挂到欢迎层给出的容器里。
 * 返回卸载函数：卸载 React root 并清空容器，避免残留订阅。
 */
export function mountWelcome(host: HTMLElement, options: WelcomeMountOptions): () => void {
  if (root) {
    root.unmount();
    root = null;
  }
  host.textContent = "";
  root = createRoot(host);
  root.render(<WelcomeCard {...options} />);
  host.dataset.ready = "1";
  return () => {
    if (root) {
      root.unmount();
      root = null;
    }
    host.textContent = "";
    delete host.dataset.ready;
  };
}