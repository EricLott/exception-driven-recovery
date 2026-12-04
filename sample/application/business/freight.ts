export function freightCents(row: any): any {
  return row.total > row.threshold ? 0 : row.fee;
}
