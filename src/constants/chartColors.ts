/**
 * 全应用统一的图表/标识调色板 —— 与黑白磨砂玻璃主题配套的灰阶色系。
 * 只用白 / 灰 / 黑拉开层次，不给页面增加额外色相；任何图表、占比环、
 * 图例都从这里取色，保证同一实体在不同页面颜色一致。
 */
export const CHART_PALETTE = [
  "#f5f5f6", // silver white
  "#a3a3a9", // mid grey
  "#727279", // graphite
  "#d2d2d5", // light grey
  "#8a8a91", // slate grey
  "#bdbdc2", // ash
  "#5e5e65", // charcoal
  "#e4e4e6", // off-white
] as const;

/** 用户/主机两个基础序列的固定色，保证跨页面语义一致。 */
export const SERIES_COLORS = {
  user: CHART_PALETTE[0],
  host: CHART_PALETTE[1],
} as const;

/** 按索引取色，超出调色板长度时循环。 */
export function colorForIndex(index: number): string {
  return CHART_PALETTE[((index % CHART_PALETTE.length) + CHART_PALETTE.length) % CHART_PALETTE.length];
}
