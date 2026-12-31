import reducer from "redux/reducers/sync";
import * as selectors from "redux/selectors/sync";

const init = (): any => reducer(undefined, { type: "@@INIT" });

describe("sync selectors", () => {
  // Each selector and the state key it reads. A renamed key in the reducer would otherwise read as undefined
  // everywhere without an error.
  const pairs: Array<[keyof typeof selectors, string]> = [
    ["selectHasSyncedWallet", "hasSyncedWallet"],
    ["selectSyncHash", "syncHash"],
    ["selectSyncData", "syncData"],
    ["selectSetSyncErrorMessage", "setSyncErrorMessage"],
    ["selectGetSyncErrorMessage", "getSyncErrorMessage"],
    ["selectGetSyncIsPending", "getSyncIsPending"],
    ["selectSetSyncIsPending", "setSyncIsPending"],
    ["selectHashChanged", "hashChanged"],
    ["selectSyncApplyIsPending", "syncApplyIsPending"],
    ["selectSyncApplyErrorMessage", "syncApplyErrorMessage"],
    ["selectSyncApplyPasswordError", "syncApplyPasswordError"],
    ["selectSyncIsLocked", "syncLocked"],
    ["selectPrefsReady", "prefsReady"],
    ["selectSyncFatalError", "fatalError"],
  ];

  it.each(pairs)("%s reads a key the reducer has", (name, key) => {
    expect(Object.keys(init())).toContain(key);
    const marker = { marker: name };
    expect((selectors[name] as any)({ sync: { ...init(), [key]: marker } })).toBe(marker);
  });

  it("has a selector test for every selector", () => {
    expect(
      Object.keys(selectors)
        .filter((name) => name.startsWith("select"))
        .sort()
    ).toEqual(pairs.map(([name]) => name).sort());
  });

  it("answers undefined, not an error, before the sync state exists", () => {
    expect(selectors.selectSyncHash({} as any)).toBeUndefined();
  });
});
