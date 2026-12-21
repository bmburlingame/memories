/* Photo Vault share target: claim POST/GET /share-target and stash files for the upload queue. */
(function () {
  var SHARE_PATH = "/share-target";
  var DB_NAME = "photovault-uploads";
  var DB_VERSION = 2;
  var QUEUE_STORE = "queue";
  var SHARE_STORE = "share-inbox";
  var MEDIA_EXT = /\.(avif|bmp|gif|heic|heif|jpe?g|png|webp|3gp|m4v|mov|mp4|mpeg|mpg|webm)$/i;

  function isShareable(file) {
    if (!file || typeof file === "string") return false;
    var type = file.type || "";
    if (type.indexOf("image/") === 0 || type.indexOf("video/") === 0) return true;
    return MEDIA_EXT.test(file.name || "");
  }

  function openDb() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(QUEUE_STORE)) db.createObjectStore(QUEUE_STORE, { keyPath: "id" });
        if (!db.objectStoreNames.contains(SHARE_STORE)) db.createObjectStore(SHARE_STORE, { keyPath: "id" });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function saveFiles(files) {
    if (!files.length) return Promise.resolve();
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(SHARE_STORE, "readwrite");
        var store = tx.objectStore(SHARE_STORE);
        files.forEach(function (file) {
          store.put({
            id: crypto.randomUUID(),
            name: file.name,
            type: file.type,
            size: file.size,
            lastModified: file.lastModified,
            blob: file,
          });
        });
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }

  function collectFiles(formData) {
    var named = formData.getAll("media").filter(isShareable);
    if (named.length) return named;
    var extras = [];
    formData.forEach(function (value) {
      if (isShareable(value)) extras.push(value);
    });
    return extras;
  }

  self.addEventListener("fetch", function (event) {
    var url = new URL(event.request.url);
    if (url.pathname !== SHARE_PATH) return;

    if (event.request.method === "GET") {
      event.respondWith(Response.redirect("/upload?from=share", 303));
      return;
    }

    if (event.request.method !== "POST") return;

    event.respondWith((async function () {
      try {
        var formData = await event.request.formData();
        await saveFiles(collectFiles(formData));
      } catch (error) {
        // Still send the user to Upload so a failed share is visible in the app.
      }
      return Response.redirect("/upload?from=share", 303);
    })());
  });
})();
