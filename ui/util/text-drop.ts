// Input types that hold free text; dropping on e.g. a checkbox or file input does nothing useful.
const TEXT_INPUTS = ["text", "search", "url", "email", "tel", "password", "number"];

/**
 * True when text (not a file) is dragged over or dropped on a field that accepts it.
 */
export function isTextDropOnInput(event: DragEvent): boolean {
  const { target, dataTransfer } = event;
  if (!(target instanceof HTMLElement) || !dataTransfer) return false;

  const types = Array.from(dataTransfer.types);
  if (types.includes("Files") || !types.includes("text/plain")) return false;

  if (target instanceof HTMLInputElement) {
    return TEXT_INPUTS.includes(target.type) && !target.disabled && !target.readOnly;
  }
  if (target instanceof HTMLTextAreaElement) {
    return !target.disabled && !target.readOnly;
  }
  return target.isContentEditable === true;
}
