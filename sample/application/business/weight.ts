export function shipmentWeight(row: any): any {
  return row.boxes + row.kilogramsPerBox;
}
