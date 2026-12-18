export function advanceProjectionSequence(
  current: bigint,
  buffered: readonly bigint[],
  incoming: bigint,
): { contiguous: bigint; buffered: bigint[] } {
  const waiting = new Set(buffered);
  waiting.add(incoming);
  let contiguous = current;
  while (waiting.delete(contiguous + 1n)) contiguous += 1n;
  return {
    contiguous,
    buffered: [...waiting].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  };
}
