declare const __MOMENTUM_LITE__: boolean;

export const IS_LITE = typeof __MOMENTUM_LITE__ !== "undefined" && __MOMENTUM_LITE__;
export const PRODUCT_NAME = IS_LITE ? "Momentum Lite" : "Momentum";
