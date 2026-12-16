// Rút gọn object track của SoundCloud về những gì cần cho việc so khớp.
export function simplify(t) {
  const ms = t.full_duration || t.duration || 0;
  return {
    id: t.id,
    url: t.permalink_url,
    title: t.title || "",
    user: t.user?.username || "",
    pubArtist: t.publisher_metadata?.artist || "",
    duration: ms ? Math.round(ms / 1000) : null,
  };
}
