import { supabase } from "./supabase.js";

const STORAGE_BUCKET = "user-photos";
const LIBRARY_TABLE = "photo_libraries";
const LIBRARY_CACHE_DB = "photos-library-cache";
const LIBRARY_CACHE_STORE = "libraries";
const LIBRARY_CACHE_TTL = 22 * 60 * 60 * 1000;
let libraryCacheDbPromise;

function openLibraryCache() {
  if (!libraryCacheDbPromise) {
    libraryCacheDbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(LIBRARY_CACHE_DB, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(LIBRARY_CACHE_STORE, { keyPath: "userId" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Could not open the local photo cache."));
      request.onblocked = () => reject(new Error("The local photo cache is blocked by another tab."));
    }).catch((error) => {
      libraryCacheDbPromise = null;
      throw error;
    });
  }
  return libraryCacheDbPromise;
}

export async function readCachedLibrary(userId) {
  const db = await openLibraryCache();
  const record = await new Promise((resolve, reject) => {
    const transaction = db.transaction(LIBRARY_CACHE_STORE, "readonly");
    const request = transaction.objectStore(LIBRARY_CACHE_STORE).get(userId);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error("Could not read the local photo cache."));
    transaction.onabort = () => reject(transaction.error || new Error("Could not read the local photo cache."));
  });
  if (!record) return null;
  if (record.expiresAt <= Date.now()) {
    await clearCachedLibrary(userId);
    return null;
  }
  return { library: record.library, expiresAt: record.expiresAt };
}

export async function writeCachedLibrary(userId, library, expiresAt = Date.now() + LIBRARY_CACHE_TTL) {
  const db = await openLibraryCache();
  const photos = library.photos.map((photo) => {
    const {
      fileBlob, thumbnailBlob, ...cachedPhoto
    } = photo;
    return cachedPhoto;
  });
  await new Promise((resolve, reject) => {
    const transaction = db.transaction(LIBRARY_CACHE_STORE, "readwrite");
    transaction.objectStore(LIBRARY_CACHE_STORE).put({
      userId,
      expiresAt,
      library: { ...library, photos },
    });
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error || new Error("Could not save the local photo cache."));
    transaction.onabort = () => reject(transaction.error || new Error("Could not save the local photo cache."));
  });
}

export async function clearCachedLibrary(userId) {
  const db = await openLibraryCache();
  await new Promise((resolve, reject) => {
    const transaction = db.transaction(LIBRARY_CACHE_STORE, "readwrite");
    transaction.objectStore(LIBRARY_CACHE_STORE).delete(userId);
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error || new Error("Could not clear the local photo cache."));
    transaction.onabort = () => reject(transaction.error || new Error("Could not clear the local photo cache."));
  });
}

function requireSupabase() {
  if (!supabase) {
    throw new Error("Cloud storage is not configured. Add the Supabase URL and public anon key to the environment.");
  }
  return supabase;
}

function safeFileName(fileName) {
  return (fileName || "photo").replace(/[^\w.-]/g, "_").slice(0, 180);
}

function isRetryableUploadError(error) {
  if (error instanceof TypeError) return true;
  const statusCode = Number(error?.statusCode);
  return statusCode === 408 || statusCode === 425 || statusCode === 429 || statusCode >= 500;
}

function getErrorMessage(error) {
  return error instanceof Error ? error.message : error?.message || String(error);
}

async function uploadMedia(client, userId, photo) {
  if (!photo.fileBlob || (!photo.mediaDirty && photo.storagePath && (photo.type === "video" || photo.thumbnailPath))) return photo;
  const photoFolder = `${userId}/${encodeURIComponent(String(photo.id))}`;
  const path = photo.storagePath || `${photoFolder}/${safeFileName(photo.fileName || photo.title)}`;
  const thumbnailPath = photo.type === "video" ? null : (
    photo.thumbnailPath && !photo.mediaDirty
      ? photo.thumbnailPath
      : `${photoFolder}/thumbnail-${Date.now()}.webp`
  );
  let thumbnailBlob;
  if (thumbnailPath && (!photo.thumbnailPath || photo.mediaDirty)) {
    let bitmap;
    try {
      bitmap = await createImageBitmap(photo.fileBlob);
      const scale = Math.min(1, 480 / bitmap.width, 480 / bitmap.height);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Your browser could not prepare an image preview.");
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      thumbnailBlob = await new Promise((resolve, reject) => {
        canvas.toBlob((result) => {
          if (result) resolve(result);
          else reject(new Error("Your browser could not create an image preview."));
        }, "image/webp", 0.72);
      });
    } finally {
      bitmap?.close();
    }
  }
  let lastError;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      if (!photo.storagePath || photo.mediaDirty) {
        const { error } = await client.storage.from(STORAGE_BUCKET).upload(path, photo.fileBlob, {
          contentType: photo.fileBlob.type || "application/octet-stream",
          upsert: true,
        });
        if (error) throw error;
      }
      if (thumbnailBlob && thumbnailPath) {
        const { error } = await client.storage.from(STORAGE_BUCKET).upload(thumbnailPath, thumbnailBlob, {
          contentType: thumbnailBlob.type || "image/png",
          upsert: true,
        });
        if (error) throw error;
      }
      return {
        ...photo,
        storagePath: path,
        ...(thumbnailBlob ? { thumbnailSrc: URL.createObjectURL(thumbnailBlob) } : {}),
        ...(thumbnailPath ? { thumbnailPath } : {}),
        mediaDirty: false,
      };
    } catch (error) {
      lastError = error;
    }

    if (!isRetryableUploadError(lastError) || attempt === 2) break;
    await new Promise((resolve) => window.setTimeout(resolve, 400 * (2 ** attempt)));
  }

  throw new Error(`Could not upload “${photo.title || "photo"}”: ${getErrorMessage(lastError)}`);
}

async function uploadPhotos(client, userId, photos) {
  const uploadedPhotos = new Array(photos.length);
  const failures = [];
  let nextIndex = 0;

  async function uploadNext() {
    while (nextIndex < photos.length) {
      const index = nextIndex;
      nextIndex += 1;
      try {
        uploadedPhotos[index] = await uploadMedia(client, userId, photos[index]);
      } catch (error) {
        failures.push(error);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(3, photos.length) }, () => uploadNext()));
  if (failures.length) {
    const firstError = getErrorMessage(failures[0]);
    throw new Error(failures.length === 1
      ? firstError
      : `${failures.length} images could not be uploaded. ${firstError}`);
  }
  return uploadedPhotos;
}

function serializePhoto(photo) {
  const {
    src, thumbnailSrc, thumbnailBlob, fileBlob, mediaDirty, driveFileId, mediaMissing, ...metadata
  } = photo;
  if (mediaMissing) {
    delete metadata.storagePath;
    metadata.mediaMissing = true;
  }
  return metadata;
}

export async function downloadPhotoMedia(photo) {
  if (photo.fileBlob) return photo.fileBlob;
  if (!photo.storagePath) throw new Error(`Could not download “${photo.title || "photo"}”: original file is unavailable.`);

  const { data, error } = await requireSupabase().storage.from(STORAGE_BUCKET).download(photo.storagePath);
  if (error) throw new Error(`Could not download “${photo.title || "photo"}”: ${error.message}`);
  return data;
}

export async function loadLibrary(userId) {
  if (!userId) throw new Error("Sign in before loading your cloud library.");
  const client = requireSupabase();
  const { data, error } = await client
    .from(LIBRARY_TABLE)
    .select("photos, albums, person_names")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) throw new Error(`Could not load your cloud library: ${error.message}`);
  if (!data) return null;

  const savedPhotos = data.photos || [];
  const photosWithStorage = savedPhotos.filter((photo) => photo.storagePath && !photo.mediaMissing);
  const photosWithThumbnails = photosWithStorage.filter((photo) => photo.thumbnailPath);
  let signedUrlByPath = new Map();
  if (photosWithStorage.length) {
    const { data: signedFiles, error: signedError } = await client.storage
      .from(STORAGE_BUCKET)
      .createSignedUrls([
        ...photosWithStorage.map((photo) => photo.storagePath),
        ...photosWithThumbnails.map((photo) => photo.thumbnailPath),
      ], 60 * 60 * 24);
    if (signedError) throw new Error(`Could not load your cloud photos: ${signedError.message}`);
    signedUrlByPath = new Map((signedFiles || []).map((file) => [file.path, file]));
  }

  const photos = savedPhotos.map((photo) => {
    if (photo.mediaMissing) return { ...photo, src: "" };
    if (!photo.storagePath) return photo;
    const signedFile = signedUrlByPath.get(photo.storagePath);
    if (signedFile?.error) {
      const message = typeof signedFile.error === "string" ? signedFile.error : signedFile.error.message;
      const statusCode = typeof signedFile.error === "object" ? signedFile.error.statusCode : undefined;
      if (String(statusCode) === "404" || message === "Object not found") {
        return { ...photo, src: "", mediaMissing: true };
      }
      throw new Error(`Could not load “${photo.title || "photo"}”: ${message || "could not create a private image URL"}.`);
    }
    if (!signedFile?.signedUrl) {
      throw new Error(`Could not load “${photo.title || "photo"}”: could not create a private image URL.`);
    }
    const signedThumbnail = photo.thumbnailPath ? signedUrlByPath.get(photo.thumbnailPath) : null;
    return {
      ...photo,
      src: signedFile.signedUrl,
      thumbnailSrc: signedThumbnail?.signedUrl || signedFile.signedUrl,
      mediaMissing: false,
    };
  });
  const photosById = new Map(photos.map((photo) => [String(photo.id), photo]));
  return {
    photos,
    albums: (data.albums || []).map((album) => ({
      ...album,
      cover: album.coverPhotoId
        ? photosById.get(String(album.coverPhotoId))?.src || album.cover || ""
        : album.cover,
    })),
    personNames: data.person_names || {},
  };
}

export async function saveLibrary(photos, albums, personNames, userId) {
  if (!userId) throw new Error("Sign in before saving your cloud library.");
  const client = requireSupabase();

  const uploadedPhotos = await uploadPhotos(client, userId, photos);
  const savedAlbums = albums.map((album) => {
    const coverPhoto = uploadedPhotos.find((photo) => (
      String(photo.id) === String(album.coverPhotoId) || photo.src === album.cover
    ));
    const coverPhotoId = album.coverPhotoId || (coverPhoto?.storagePath ? coverPhoto.id : null);
    return {
      ...album,
      ...(coverPhotoId ? { coverPhotoId } : {}),
      cover: coverPhotoId || album.cover?.startsWith("blob:") ? null : album.cover,
    };
  });
  const { error } = await client
    .from(LIBRARY_TABLE)
    .upsert({
      user_id: userId,
      photos: uploadedPhotos.map(serializePhoto),
      albums: savedAlbums,
      person_names: personNames,
      updated_at: new Date().toISOString(),
    }, { onConflict: "user_id" });

  if (error) throw new Error(`Could not save your cloud library: ${error.message}`);

  return uploadedPhotos;
}
