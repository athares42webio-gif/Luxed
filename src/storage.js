import { supabase } from "./supabase.js";

const STORAGE_BUCKET = "user-photos";
const LIBRARY_TABLE = "photo_libraries";

function requireSupabase() {
  if (!supabase) {
    throw new Error("Cloud storage is not configured. Add the Supabase URL and public anon key to the environment.");
  }
  return supabase;
}

function safeFileName(fileName) {
  return (fileName || "photo").replace(/[^\w.-]/g, "_").slice(0, 180);
}

async function uploadMedia(client, userId, photo) {
  if (!photo.fileBlob || (!photo.mediaDirty && photo.storagePath)) return photo;
  const path = `${userId}/${encodeURIComponent(String(photo.id))}/${safeFileName(photo.fileName || photo.title)}`;
  const { error } = await client.storage.from(STORAGE_BUCKET).upload(path, photo.fileBlob, {
    contentType: photo.fileBlob.type || "application/octet-stream",
    upsert: true,
  });
  if (error) throw new Error(`Could not upload “${photo.title || "photo"}”: ${error.message}`);
  return { ...photo, storagePath: path, mediaDirty: false };
}

function serializePhoto(photo) {
  const {
    src, fileBlob, mediaDirty, driveFileId, ...metadata
  } = photo;
  return metadata;
}

async function restoreMedia(client, photo) {
  if (!photo.storagePath) return photo;
  const { data, error } = await client.storage.from(STORAGE_BUCKET).download(photo.storagePath);
  if (error) throw new Error(`Could not download “${photo.title || "photo"}”: ${error.message}`);
  return {
    ...photo,
    fileBlob: data,
    mediaDirty: false,
    src: URL.createObjectURL(data),
  };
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

  const photos = await Promise.all((data.photos || []).map((photo) => restoreMedia(client, photo)));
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
  const { data: previousLibrary, error: previousError } = await client
    .from(LIBRARY_TABLE)
    .select("photos")
    .eq("user_id", userId)
    .maybeSingle();
  if (previousError) throw new Error(`Could not check your existing cloud library: ${previousError.message}`);

  const uploadedPhotos = await Promise.all(photos.map((photo) => uploadMedia(client, userId, photo)));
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

  const activePaths = new Set(uploadedPhotos.map((photo) => photo.storagePath).filter(Boolean));
  const orphanedPaths = (previousLibrary?.photos || [])
    .map((photo) => photo.storagePath)
    .filter((path) => path && !activePaths.has(path));
  if (orphanedPaths.length) {
    const { error: cleanupError } = await client.storage.from(STORAGE_BUCKET).remove(orphanedPaths);
    if (cleanupError) {
      throw new Error(`Your library was saved, but removed media could not be cleaned up: ${cleanupError.message}`);
    }
  }

  return uploadedPhotos;
}
