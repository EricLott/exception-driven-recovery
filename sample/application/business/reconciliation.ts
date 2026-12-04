export function remainingLoads(row: any): any {
  return row.scheduled + row.dispatched;
}
