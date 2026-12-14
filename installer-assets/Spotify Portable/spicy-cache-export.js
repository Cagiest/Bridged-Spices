// Spicy Lyrics cache bridge.
// Reads only the local Cache Storage entry that Spicy Lyrics already loaded.
// It never performs a lyrics request, reads Spotify credentials, or downloads files.
(function spicyCacheExport() {
  "use strict";

  var CACHE_NAME = "SpicyLyrics_LyricsStore_g1";
  var seen = new Set();
  var retryTimers = new Map();
  var RETRIES = 12;
  var RETRY_MS = 1000;

  function trackInfo() {
    var p = Spicetify.Player && Spicetify.Player.data;
    var item = p && (p.item || p.track);
    var meta = (item && item.metadata) || {};
    if (!item) return null;
    var uri = item.uri || meta.uri || "";
    var match = /^spotify:track:([^:]+)$/.exec(uri);
    if (!match) return null;
    var artists = Array.isArray(item.artists) ? item.artists : [];
    var artist = artists.map(function (a) { return a && a.name; }).filter(Boolean).join(", ");
    return {
      id: match[1],
      uri: uri,
      title: item.name || meta.title || "",
      artist: artist || meta.artist_name || "",
      album: (item.album && item.album.name) || meta.album_name || "",
      durationMs: Number((Spicetify.Player.getDuration && Spicetify.Player.getDuration()) || item.duration || 0) || 0,
    };
  }

  function publishLyrics(track, envelope) {
    var payload = {
      schema: "spicy-lyrics-cache-export/v1",
      exportedAt: new Date().toISOString(),
      track: track,
      cache: {
        name: CACHE_NAME,
        version: envelope.CacheVersion,
        expiresAt: envelope.ExpiresAt,
      },
      timedLyrics: envelope.Content,
    };
    console.log("[spicy-cache-export] cached lyrics ready", track.id, track.title);
    window.dispatchEvent(new CustomEvent("spicycacheexport", { detail: payload }));
  }

  async function tryExport(track, attempt) {
    if (!track || seen.has(track.uri)) return;
    try {
      var cache = await caches.open(CACHE_NAME);
      var response = await cache.match("/" + track.id);
      if (!response) {
        if (attempt < RETRIES) retryTimers.set(track.uri, setTimeout(function () { tryExport(track, attempt + 1); }, RETRY_MS));
        else console.info("[spicy-cache-export] no cached lyrics", track.id, track.title);
        return;
      }
      var envelope = await response.json();
      if (!envelope || !envelope.Content || !envelope.CacheVersion) return;
      seen.add(track.uri);
      publishLyrics(track, envelope);
    } catch (e) {
      console.warn("[spicy-cache-export] cache read failed", e);
    }
  }

  function onSongChange() {
    var track = trackInfo();
    if (!track) return;
    var old = retryTimers.get(track.uri);
    if (old) clearTimeout(old);
    // Spicy may write its cache shortly after the player event.
    setTimeout(function () { tryExport(track, 0); }, 1200);
  }

  function boot() {
    if (!window.Spicetify || !Spicetify.Player || !window.caches) {
      setTimeout(boot, 500);
      return;
    }
    window.SpicyCacheExport = { exportCurrent: onSongChange, cacheName: CACHE_NAME };
    // The overlay queues a Spotify track ID on its loopback server. Selecting it
    // here keeps authentication and playback state inside the real Spotify client.
    var lastCommand = "";
    async function pollTrackCommand() {
      try {
        var res = await fetch("http://127.0.0.1:8766/portable-track", { cache: "no-store" });
        if (!res.ok) return;
        var data = await res.json();
        var id = data && data.id;
        if (!/^[A-Za-z0-9]{22}$/.test(id || "") || id === lastCommand) return;
        lastCommand = id;
        if (Spicetify.Player.setVolume) Spicetify.Player.setVolume(0);
        if (Spicetify.Player.playUri) Spicetify.Player.playUri("spotify:track:" + id);
        setTimeout(function () { try { if (Spicetify.Player.pause) Spicetify.Player.pause(); } catch (e) {} }, 1200);
      } catch (e) {}
    }
    setInterval(pollTrackCommand, 500);
    try { Spicetify.Player.addEventListener("songchange", onSongChange); } catch (e) {}
    onSongChange();
    console.log("[spicy-cache-export] ready");
  }
  boot();
})();
