export type DiffKind = 'equal' | 'added' | 'removed';

export interface DiffLine {
  kind: DiffKind;
  text: string;
}

export function diffLines(before: string, after: string): DiffLine[] {
  const left = before.replace(/\r\n?/g, '\n').split('\n');
  const right = after.replace(/\r\n?/g, '\n').split('\n');
  const table = Array.from({ length: left.length + 1 }, () =>
    Array<number>(right.length + 1).fill(0)
  );

  for (let row = left.length - 1; row >= 0; row -= 1) {
    for (let column = right.length - 1; column >= 0; column -= 1) {
      table[row][column] =
        left[row] === right[column]
          ? table[row + 1][column + 1] + 1
          : Math.max(table[row + 1][column], table[row][column + 1]);
    }
  }

  const result: DiffLine[] = [];
  let row = 0;
  let column = 0;
  while (row < left.length && column < right.length) {
    if (left[row] === right[column]) {
      result.push({ kind: 'equal', text: left[row] });
      row += 1;
      column += 1;
    } else if (table[row + 1][column] >= table[row][column + 1]) {
      result.push({ kind: 'removed', text: left[row] });
      row += 1;
    } else {
      result.push({ kind: 'added', text: right[column] });
      column += 1;
    }
  }
  while (row < left.length) {
    result.push({ kind: 'removed', text: left[row] });
    row += 1;
  }
  while (column < right.length) {
    result.push({ kind: 'added', text: right[column] });
    column += 1;
  }
  return result;
}
