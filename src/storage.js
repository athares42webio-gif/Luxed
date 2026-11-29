const DATABASE_NAME = "photos-library";
const DATABASE_VERSION = 1;
const LIBRARY_KEY = "library";

function comparableRecord(record, fieldsToIgnore) {
  const copy = { ...record };
  fieldsToIgnore.forEach((field) => delete copy[field]);
  return JSON.stringify(copy);
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) {
      reject(new Error("This browser does not support local photo storage."));
      return;
    }

    const request = window.indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains("library")) {
        request.result.createObjectStore("library", { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not open local photo storage."));
  });
}

export async function loadLibrary() {
  const database = await openDatabase();
  try {
    const record = await new Promise((resolve, reject) => {
      const request = database.transaction("library", "readonly").objectStore("library").get(LIBRARY_KEY);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error("Could not read the saved photo library."));
    });

    if (!record) return null;
    return {
      albums: (record.albums || []).map((album) => ({
        ...album,
        syncUpdatedAt: album.syncUpdatedAt || record.savedAt || Date.now(),
      })),
      photos: record.photos.map((photo) => ({
        ...photo,
        syncUpdatedAt: photo.syncUpdatedAt || record.savedAt || Date.now(),
        src: photo.fileBlob ? URL.createObjectURL(photo.fileBlob) : photo.src,
      })),
    };
  } finally {
    database.close();
  }
}

export async function saveLibrary(photos, albums) {
  const database = await openDatabase();
  try {
    await new Promise((resolve, reject) => {
      const transaction = database.transaction("library", "readwrite");
      const store = transaction.objectStore("library");
      const request = store.get(LIBRARY_KEY);
      request.onsuccess = () => {
        const previous = request.result;
        const previousPhotos = new Map((previous?.photos || []).map((photo) => [String(photo.id), photo]));
        const previousAlbums = new Map((previous?.albums || []).map((album) => [String(album.id), album]));
        const now = Date.now();
        const savedPhotos = photos.map((photo) => {
          const previousPhoto = previousPhotos.get(String(photo.id));
          const unchanged = previousPhoto
            && comparableRecord(previousPhoto, ["src", "fileBlob", "faces", "faceAnalyzedAt", "syncUpdatedAt", "driveFileId"])
              === comparableRecord(photo, ["src", "fileBlob", "faces", "faceAnalyzedAt", "syncUpdatedAt", "driveFileId"]);
          return {
            ...photo,
            src: photo.fileBlob || photo.src.startsWith("blob:") ? null : photo.src,
            fileBlob: photo.fileBlob || null,
            syncUpdatedAt: unchanged
              ? previousPhoto.syncUpdatedAt || photo.syncUpdatedAt || now
              : now,
          };
        });
        const savedAlbums = albums.map((album) => {
          const previousAlbum = previousAlbums.get(String(album.id));
          const unchanged = previousAlbum
            && comparableRecord(previousAlbum, ["syncUpdatedAt", "cover"])
              === comparableRecord(album, ["syncUpdatedAt", "cover"]);
          return {
            ...album,
            syncUpdatedAt: unchanged
              ? previousAlbum.syncUpdatedAt || album.syncUpdatedAt || now
              : now,
          };
        });

        store.put({
          id: LIBRARY_KEY,
          photos: savedPhotos,
          albums: savedAlbums,
          savedAt: now,
        });
      };
      request.onerror = () => reject(request.error || new Error("Could not read the previous photo library before saving."));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error("Could not save your photo library."));
      transaction.onabort = () => reject(transaction.error || new Error("Saving your photo library was interrupted."));
    });
  } finally {
    database.close();
  }
}
