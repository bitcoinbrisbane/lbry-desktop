import path from "path";
import { regexInvalidURI } from "util/lbryURI";

// Characters that cannot be in a claim name become dashes.
export function parsePublishName(name: string): string {
  return name.replace(new RegExp(regexInvalidURI, "gu"), "-");
}

// The name to put in the publish form when a file is chosen, or null to leave the name alone. The file name is only
// a default: it never replaces a name the person typed, never renames a claim being edited, and so the "post.md"
// temporary file behind a text post cannot rename the post (#592, #594).
export function defaultPublishName(filePath: string, currentName: string | null | undefined, isStillEditing: boolean) {
  if (isStillEditing || currentName) return null;
  return parsePublishName(path.parse(filePath).name);
}
