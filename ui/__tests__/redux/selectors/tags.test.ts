import {
  makeSelectIsFollowingTag,
  selectFollowedTags,
  selectFollowedTagsList,
  selectKnownTagsByName,
  selectUnfollowedTags,
} from "redux/selectors/tags";

const root = (followedTags: string[], known: string[] = []): any => ({
  tags: { followedTags, knownTags: Object.fromEntries(known.map((name) => [name, { name }])) },
});

describe("tags selectors", () => {
  it("lists followed tags as lowercase names in alphabetical order", () => {
    expect(selectFollowedTags(root(["Music", "art", "Zebra"]))).toEqual([
      { name: "art" },
      { name: "music" },
      { name: "zebra" },
    ]);
  });

  it("does not reorder the stored list", () => {
    const state = root(["music", "art"]);
    selectFollowedTags(state);
    expect(selectFollowedTagsList(state)).toEqual(["music", "art"]);
  });

  it("gives the same list object until the followed tags change", () => {
    const state = root(["music"]);
    expect(selectFollowedTags(state)).toBe(selectFollowedTags({ ...state, other: 1 }));
  });

  it("lists the known tags that are not followed", () => {
    const state = root(["art"], ["art", "Music", "gaming"]);
    expect(selectUnfollowedTags(state)).toEqual([{ name: "music" }, { name: "gaming" }]);
    expect(Object.keys(selectKnownTagsByName(state))).toEqual(["art", "Music", "gaming"]);
  });

  it("has nothing unfollowed when every known tag is followed, or none are known", () => {
    expect(selectUnfollowedTags(root(["art"], ["art"]))).toEqual([]);
    expect(selectUnfollowedTags(root(["art"]))).toEqual([]);
  });

  it("says whether a tag is followed, whatever its case", () => {
    const state = root(["Music"]);
    expect(makeSelectIsFollowingTag("MUSIC")(state)).toBe(true);
    expect(makeSelectIsFollowingTag("art")(state)).toBe(false);
    expect(makeSelectIsFollowingTag("art")(root([]))).toBe(false);
  });
});
