/**
 * 实验室新版页面的状态标签字体：Sart Sans（光锥宋）。
 * 试用版字体只放在本机 public/fonts/sart-sans/（不入库），缺失时静默回落到界面字体。
 */
export const LABS_STATUS_FONT_FAMILY = "Sart Sans Lab";

let loading: Promise<void> | undefined;

export function ensureLabsStatusFont(): void {
  if (loading || typeof document === "undefined" || typeof FontFace === "undefined") return;
  const source = new URL("fonts/sart-sans/SartSansDemo-Regular.ttf", document.baseURI).href;
  loading = new FontFace(LABS_STATUS_FONT_FAMILY, `url("${source}")`, { weight: "400", style: "normal" })
    .load()
    .then((face) => {
      document.fonts.add(face);
      // 光锥宋墨迹重心略高，标记 font 已就绪后由 CSS 做 2px 级视觉居中校正；回落到界面字体时不校正。
      document.documentElement.dataset.labsStatusFont = "sart";
    })
    .catch((error) => { console.warn("[labs] 状态字体加载失败，已回落界面字体", error); });
}
