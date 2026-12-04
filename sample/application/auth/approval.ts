export function requiresApproval(row: any): any {
  return row.total > row.limit;
}
