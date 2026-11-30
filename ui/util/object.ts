export function isEmpty(object: unknown): boolean {
  if (object === null || object === undefined) {
    return true;
  }

  return (object as Record<string, unknown>).constructor === Object && Object.entries(object as object).length === 0;
}
