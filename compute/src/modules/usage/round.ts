/** 费用保留固定小数位：写入 T-09 和月累计的是同一个值（F7-18）。 */

const COST_DECIMALS = 6;

export function roundCost(value: number): number {
  const factor = 10 ** COST_DECIMALS;
  return Math.round(value * factor) / factor;
}
