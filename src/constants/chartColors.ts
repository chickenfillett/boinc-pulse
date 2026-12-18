/**
 * 全应用统一的图表/标识调色板 —— 与磨砂玻璃主题配套的低饱和冷色系。
 * 冰蓝是唯一主强调色，其余只作区分色，避免高饱和“霓虹全家桶”。
 * 任何图表、占比环、图例都从这里取色，保证同一实体在不同页面颜色一致。
 */
export const CHART_PALETTE = [
  "#9bd8ff", // ice blue
  "#7ce0b8", // mint
  "#b3aefc", // periwinkle
  "#f0c674", // amber
  "#6fc3ff", // deep ice
  "#a7e3d4", // pale mint
  "#ffb3c1", // rose (low-saturation)
  "#e3d6a8", // sand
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
