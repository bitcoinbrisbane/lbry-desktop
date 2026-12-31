import {
  makeSelectNotificationForCommentId,
  selectError,
  selectToast,
  selectUnreadNotificationCount,
  selectUnseenNotificationCount,
} from "redux/selectors/notifications";

const root = (notifications: any): any => ({ notifications: { toasts: [], errors: [], ...notifications } });
const note = (id: number, extra: any = {}) => ({ id, is_read: false, is_seen: false, ...extra });

describe("notifications selectors", () => {
  it("counts unread and unseen separately", () => {
    const state = root({
      notifications: [note(1), note(2, { is_seen: true }), note(3, { is_read: true, is_seen: true })],
    });
    expect(selectUnreadNotificationCount(state)).toBe(2);
    expect(selectUnseenNotificationCount(state)).toBe(1);
  });

  it("counts zero before notifications have been fetched", () => {
    expect(selectUnreadNotificationCount(root({ notifications: undefined }))).toBe(0);
    expect(selectUnseenNotificationCount(root({ notifications: null }))).toBe(0);
    expect(selectUnreadNotificationCount(root({ notifications: [] }))).toBe(0);
  });

  it("finds the notification for a comment by its hash", () => {
    const wanted = note(2, { notification_parameters: { dynamic: { hash: "abc" } } });
    const state = root({
      notifications: [note(1), note(3, { notification_parameters: {} }), wanted],
    });
    expect(makeSelectNotificationForCommentId("abc")(state)).toBe(wanted);
    expect(makeSelectNotificationForCommentId("zzz")(state)).toBeUndefined();
    expect(makeSelectNotificationForCommentId("abc")(root({ notifications: undefined }))).toBeFalsy();
  });

  it("shows the oldest toast first, flattened with its id", () => {
    const state = root({
      toasts: [
        { id: "t1", params: { message: "First", isError: false } },
        { id: "t2", params: { message: "Second" } },
      ],
    });
    expect(selectToast(state)).toEqual({ id: "t1", message: "First", isError: false });
    expect(selectToast(root({}))).toBeNull();
  });

  it("shows the oldest error first", () => {
    expect(selectError(root({ errors: [{ error: "Boom" }, { error: "Later" }] }))).toEqual({ error: "Boom" });
    expect(selectError(root({}))).toBeNull();
  });
});
