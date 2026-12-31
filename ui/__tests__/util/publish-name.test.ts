import { defaultPublishName, parsePublishName } from "util/publish-name";

describe("parsePublishName", () => {
  it("turns characters a claim name cannot hold into dashes, and keeps the rest", () => {
    expect(parsePublishName("my video")).toBe("my-video");
    expect(parsePublishName("a/b?c=d&e#f")).toBe("a-b-c-d-e-f");
    expect(parsePublishName("already-fine_123")).toBe("already-fine_123");
    expect(parsePublishName("größe-日本語")).toBe("größe-日本語");
  });
});

describe("defaultPublishName", () => {
  it("takes the file's name without its folder or extension when no name is set", () => {
    expect(defaultPublishName("/home/me/Videos/My Holiday.mp4", "", false)).toBe("My-Holiday");
    expect(defaultPublishName("clip.final.webm", undefined, false)).toBe("clip.final");
    expect(defaultPublishName("notes", null, false)).toBe("notes");
  });

  it("never replaces a name the person already entered", () => {
    expect(defaultPublishName("/tmp/other.mp4", "my-name", false)).toBeNull();
  });

  it("does not let the text post's temporary post.md rename a post (#592, #594)", () => {
    expect(defaultPublishName("/tmp/post.md", "my-first-post", false)).toBeNull();
  });

  it("never renames a claim that is being edited, even when its name is blank", () => {
    expect(defaultPublishName("/tmp/new-file.mp4", "existing", true)).toBeNull();
    expect(defaultPublishName("/tmp/new-file.mp4", "", true)).toBeNull();
  });
});
