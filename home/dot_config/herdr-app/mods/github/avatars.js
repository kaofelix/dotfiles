import { div } from "gpui-kit";
import { h_flex, Avatar, AvatarImage, AvatarFallback } from "gpui-base";
import { exec, appHome, checking } from "herdr";
import { avatarFile, avatarUrl, initials } from "./model.js";

// Avatars: downloaded once (curl, a few at a time) and drawn from there; image paths are relative to the app folder.
const AVATAR_DIR = "cache/github/avatars";
const AVATAR_FETCH = 'mkdir -p "$(dirname "$1")" && curl -fsSL -m 15 -o "$1.part" "$2" && mv "$1.part" "$1"';
export { AVATAR_DIR };

// Methods of the pane (mixed into it): people's pictures.
export const avatarMethods = {
  // An avatar for a login, round: a container's rounding doesn't clip an image, so the image is rounded itself. The picture once downloaded, initials until then (or if there isn't one). Hover names them.
  avatar(id, login, t, size = 18, tip = null) {
    if (!login) return div().w(size).flex_none();
    const file = avatarFile(login), ready = this.avatarState.get("file:" + file) === "ready";
    if (!ready && !this.avatarState.has(login) && !checking()) { this.avatarState.set(login, "queued"); this.avatarQueue.push(login); }
    const pic = Avatar.new().w(size).h(size).flex_none().rounded_full().overflow_hidden().bg(t.border)
      .fallback(AvatarFallback.new().size_full().flex().items_center().justify_center().text_size(Math.max(8, size * 0.42)).text_color(t.muted).child(initials(login)));
    return div().id(id).flex_none().tooltip(tip ?? login).child(ready ? pic.image(AvatarImage.new(AVATAR_DIR + "/" + file).size_full().rounded(size / 2)) : pic);
  },

  // Several people, overlapping slightly, up to three, then "+n".
  avatars(id, logins, t, size = 18, tip = null) {
    const shown = logins.slice(0, 3);
    return h_flex().id(id).flex_none().items_center().tooltip(tip ?? logins.join(", "))
      .children(shown.map((l, n) => div().when(n > 0, el => el.ml(-4)).rounded_full().border_1().border_color(t.background).child(this.avatar(id + "-" + n, l, t, size, tip ?? logins.join(", ")))))
      .when(logins.length > 3, el => el.child(div().ml(2).text_size(10.5).text_color(t.dim).child("+" + (logins.length - 3))));
  },

  fetchAvatars(cx) {
    if (this.avatarBusy || !this.avatarQueue.length) return;
    this.avatarBusy = true;
    cx.spawn(async (cx) => {
      const worker = async () => {
        for (let login; (login = this.avatarQueue.shift());) {
          const file = avatarFile(login);
          const r = await exec("sh", ["-c", AVATAR_FETCH, "sh", appHome() + "/" + AVATAR_DIR + "/" + file, avatarUrl(login)], { timeout: 20000 }).catch(() => null);
          this.avatarState.set(login, r?.code === 0 ? "ready" : "failed");
          if (r?.code === 0) { this.avatarState.set("file:" + file, "ready"); cx.notify(); }
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      this.avatarBusy = false;
      cx.notify();
    });
  },
};
