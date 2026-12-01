import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Archive, ArrowLeft, Check, ChevronDown, ChevronLeft, ChevronRight, Download, Pencil,
  CircleHelp, Cloud, Ellipsis, Heart, Image, Info, LayoutGrid, Link,
  ListFilter, MapPin, Menu, MoreHorizontal, Plus, RotateCcw, Search,
  Settings, Share2, SlidersHorizontal, Sparkles, Trash2, Upload, Users, X,
  ZoomIn, ZoomOut, Moon, Sun, RotateCw, FlipHorizontal, Play, Pause,
} from "lucide-react";
import { loadLibrary, saveLibrary } from "./storage.js";
import { isSupabaseConfigured, SUPABASE_MEDIA_BUCKET, supabase } from "./supabase.js";

const image = (id, width = 900) => `https://images.unsplash.com/${id}?auto=format&fit=crop&w=${width}&q=85`;
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const DRIVE_FOLDER_NAME = "Photos Library Backup";
const DRIVE_MANIFEST_NAME = "Photos Library Sync.json";
const DRIVE_MANIFEST_MARKER = "photosLibraryManifest";
let googleIdentityScript;
let faceEnginePromise;

function loadFaceEngine() {
  if (!faceEnginePromise) {
    faceEnginePromise = import("@vladmandic/human").then(async ({ Human }) => {
      const human = new Human({
        backend: "webgl",
        debug: false,
        modelBasePath: "/models/",
        warmup: "none",
        face: {
          enabled: true,
          detector: { enabled: true, maxDetected: 50, minConfidence: 0.5 },
          mesh: { enabled: true },
          description: { enabled: true },
          age: { enabled: false },
          gender: { enabled: false },
          emotion: { enabled: false },
          iris: { enabled: false },
          attention: { enabled: false },
          antispoof: { enabled: false },
          liveness: { enabled: false },
          gear: { enabled: false },
        },
        body: { enabled: false },
        hand: { enabled: false },
        object: { enabled: false },
        gesture: { enabled: false },
        segmentation: { enabled: false },
      });
      await human.load();
      return human;
    }).catch((error) => {
      faceEnginePromise = null;
      throw error;
    });
  }
  return faceEnginePromise;
}

function loadGoogleIdentity() {
  if (window.google?.accounts?.oauth2) return Promise.resolve(window.google);
  if (!googleIdentityScript) {
    googleIdentityScript = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.defer = true;
      script.onload = () => window.google?.accounts?.oauth2
        ? resolve(window.google)
        : reject(new Error("Google sign-in did not initialize. Please reload and try again."));
      script.onerror = () => {
        googleIdentityScript = null;
        reject(new Error("Could not load Google sign-in. Check your connection and try again."));
      };
      document.head.appendChild(script);
    });
  }
  return googleIdentityScript;
}

function requestDriveToken(clientId, prompt = "") {
  return loadGoogleIdentity().then((google) => new Promise((resolve, reject) => {
    const client = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: DRIVE_SCOPE,
      prompt,
      callback: (response) => {
        if (response.error) {
          reject(new Error(response.error_description || `Google authorization failed: ${response.error}`));
          return;
        }
        resolve({
          accessToken: response.access_token,
          expiresAt: Date.now() + Number(response.expires_in || 3600) * 1000,
        });
      },
      error_callback: (error) => reject(new Error(error.message || "Google authorization popup could not be opened.")),
    });
    client.requestAccessToken();
  }));
}

async function driveRequest(accessToken, url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...options.headers,
    },
  });
  if (!response.ok) {
    let detail = "";
    try {
      const data = await response.json();
      detail = data.error?.message || "";
    } catch {
      detail = "";
    }
    const error = new Error(detail || `Google Drive request failed (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  if (response.status === 204) return null;
  return response.json();
}

async function getDriveFolder(accessToken, existingId) {
  if (existingId) {
    try {
      const folder = await driveRequest(accessToken, `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(existingId)}?fields=id,mimeType,trashed`);
      if (folder.mimeType === "application/vnd.google-apps.folder" && !folder.trashed) return folder.id;
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }

  const params = new URLSearchParams({
    q: `name = '${DRIVE_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
    fields: "files(id,name)",
    spaces: "drive",
    pageSize: "10",
  });
  const result = await driveRequest(accessToken, `https://www.googleapis.com/drive/v3/files?${params.toString()}`);
  if (result.files?.length) return result.files[0].id;
  const folder = await driveRequest(accessToken, "https://www.googleapis.com/drive/v3/files?fields=id", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: DRIVE_FOLDER_NAME, mimeType: "application/vnd.google-apps.folder" }),
  });
  return folder.id;
}

async function createDriveUpload(accessToken, folderId, photo, blob) {
  const extension = blob.type === "image/png" ? "png" : blob.type === "image/webp" ? "webp" : blob.type === "video/mp4" ? "mp4" : blob.type.startsWith("video/") ? "video" : "jpg";
  const name = photo.fileName || `${photo.title || "Photo"}.${extension}`;
  const isUpdate = Boolean(photo.driveFileId);
  const metadata = {
    name,
    mimeType: blob.type || "application/octet-stream",
    ...(isUpdate ? {} : {
      parents: [folderId],
      description: `Backed up from Photos Library (item ${photo.id})`,
      appProperties: { photosLibraryItemId: String(photo.id) },
    }),
  };
  const params = new URLSearchParams({ uploadType: "resumable", fields: "id" });
  const endpoint = isUpdate
    ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(photo.driveFileId)}?${params.toString()}`
    : `https://www.googleapis.com/upload/drive/v3/files?${params.toString()}`;
  const sessionResponse = await fetch(endpoint, {
    method: isUpdate ? "PATCH" : "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "X-Upload-Content-Type": blob.type || "application/octet-stream",
      "X-Upload-Content-Length": String(blob.size),
    },
    body: JSON.stringify(metadata),
  });
  if (!sessionResponse.ok) {
    let detail = "";
    try {
      const data = await sessionResponse.json();
      detail = data.error?.message || "";
    } catch {
      detail = "";
    }
    const error = new Error(detail || `Could not start Google Drive upload (${sessionResponse.status}).`);
    error.status = sessionResponse.status;
    throw error;
  }
  const uploadUrl = sessionResponse.headers.get("Location");
  if (!uploadUrl) throw new Error("Google Drive did not return an upload session. Check the Drive API configuration and try again.");
  try {
    return await driveRequest(accessToken, uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": blob.type || "application/octet-stream" },
      body: blob,
    });
  } catch (error) {
    if (error.status === 401) throw error;
    try {
      const abortResponse = await fetch(uploadUrl, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!abortResponse.ok && abortResponse.status !== 404) {
        throw new Error(`Google Drive upload session cleanup failed (${abortResponse.status}).`);
      }
    } catch (cleanupError) {
      throw new Error(`${error.message} ${cleanupError.message}`);
    }
    throw error;
  }
}

function isCloudPhoto(photo) {
  return Boolean(photo.fileBlob || photo.driveFileId);
}

function toCloudPhoto(photo) {
  const {
    src, fileBlob, faces, faceAnalyzedAt, ...metadata
  } = photo;
  return metadata;
}

function isSupabasePhoto(photo) {
  return Boolean(photo.fileBlob || photo.supabasePath);
}

function toSupabasePhoto(photo) {
  const {
    src, fileBlob, faces, faceAnalyzedAt, driveFileId, ...metadata
  } = photo;
  return metadata;
}

function toCloudAlbum(album, cloudPhotos) {
  const coverPhoto = cloudPhotos.find((photo) => photo.src && photo.src === album.cover);
  const isLocalBlobCover = typeof album.cover === "string" && album.cover.startsWith("blob:");
  return {
    ...album,
    cover: isLocalBlobCover ? null : album.cover,
    ...(coverPhoto ? { coverPhotoId: coverPhoto.id } : {}),
  };
}

function photoSyncSignature(photo) {
  const { src, fileBlob, faces, faceAnalyzedAt, syncUpdatedAt, driveFileId, ...metadata } = photo;
  return JSON.stringify(metadata);
}

function albumSyncSignature(album) {
  const { syncUpdatedAt, cover, ...metadata } = album;
  return JSON.stringify(metadata);
}

async function downloadDriveFile(accessToken, fileId) {
  const response = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) {
    let detail = "";
    try {
      detail = (await response.json()).error?.message || "";
    } catch {
      detail = "";
    }
    throw new Error(detail || `Could not download a photo from Google Drive (${response.status}).`);
  }
  return response.blob();
}

async function findDriveManifest(accessToken, folderId) {
  const params = new URLSearchParams({
    q: `'${folderId}' in parents and name = '${DRIVE_MANIFEST_NAME}' and trashed = false`,
    fields: "files(id,name,modifiedTime)",
    orderBy: "modifiedTime desc",
    pageSize: "10",
  });
  const result = await driveRequest(accessToken, `https://www.googleapis.com/drive/v3/files?${params.toString()}`);
  return result.files?.[0] || null;
}

async function readDriveManifest(accessToken, manifestFile) {
  if (!manifestFile) return null;
  const blob = await downloadDriveFile(accessToken, manifestFile.id);
  let manifest;
  try {
    manifest = JSON.parse(await blob.text());
  } catch {
    throw new Error("The Google Drive library sync file is not valid JSON. It was left unchanged.");
  }
  if (manifest?.schemaVersion !== 1 || !Array.isArray(manifest.photos) || !Array.isArray(manifest.albums)) {
    throw new Error("The Google Drive library sync file has an unsupported format. It was left unchanged.");
  }
  if (manifest.photos.some((photo) => !photo || photo.id === undefined || !photo.driveFileId)
    || manifest.albums.some((album) => !album || album.id === undefined)) {
    throw new Error("The Google Drive library sync file contains invalid items. It was left unchanged.");
  }
  return manifest;
}

async function uploadDriveManifest(accessToken, folderId, existingFileId, manifest) {
  const boundary = `photos-library-${Math.random().toString(36).slice(2)}`;
  const metadata = {
    name: DRIVE_MANIFEST_NAME,
    mimeType: "application/json",
    appProperties: { [DRIVE_MANIFEST_MARKER]: "v1" },
    ...(existingFileId ? {} : { parents: [folderId] }),
  };
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`,
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(manifest)}\r\n`,
    `--${boundary}--`,
  ], { type: `multipart/related; boundary="${boundary}"` });
  const params = new URLSearchParams({ uploadType: "multipart", fields: "id,modifiedTime" });
  const endpoint = existingFileId
    ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingFileId)}?${params}`
    : `https://www.googleapis.com/upload/drive/v3/files?${params}`;
  const response = await fetch(endpoint, {
    method: existingFileId ? "PATCH" : "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": `multipart/related; boundary="${boundary}"`,
    },
    body,
  });
  if (!response.ok) {
    let detail = "";
    try {
      detail = (await response.json()).error?.message || "";
    } catch {
      detail = "";
    }
    throw new Error(detail || `Could not save the Google Drive sync file (${response.status}).`);
  }
  return response.json();
}

async function listLegacyDrivePhotos(accessToken, folderId) {
  const files = [];
  let pageToken = "";
  do {
    const params = new URLSearchParams({
      q: `'${folderId}' in parents and appProperties has { key = 'photosLibraryItemId' } and trashed = false`,
      fields: "nextPageToken,files(id,name,mimeType,modifiedTime,appProperties)",
      pageSize: "1000",
      ...(pageToken ? { pageToken } : {}),
    });
    const result = await driveRequest(accessToken, `https://www.googleapis.com/drive/v3/files?${params}`);
    files.push(...(result.files || []));
    pageToken = result.nextPageToken || "";
  } while (pageToken);

  return files.map((file) => {
    const rawId = file.appProperties?.photosLibraryItemId;
    if (!rawId) return null;
    const id = /^\d+$/.test(rawId) ? Number(rawId) : rawId;
    const extension = file.name.includes(".") ? file.name.slice(file.name.lastIndexOf(".")) : "";
    const modified = file.modifiedTime ? new Date(file.modifiedTime) : new Date();
    return {
      id,
      title: file.name.slice(0, -extension.length) || file.name,
      fileName: file.name,
      date: modified.toLocaleDateString("en-US", { month: "long", day: "2-digit", year: "numeric" }),
      place: "",
      people: [],
      albums: [],
      type: file.mimeType?.startsWith("video/") ? "video" : "photo",
      driveFileId: file.id,
      syncUpdatedAt: modified.getTime(),
      favorite: false,
      archived: false,
      trashed: false,
      src: null,
      fileBlob: null,
    };
  }).filter(Boolean);
}

async function prepareDriveBlob(photo, quality) {
  const blob = photo.fileBlob;
  if (!blob || quality !== "storage-saver" || !photo.type.startsWith("photo") || !blob.type.startsWith("image/")) return blob;
  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  if (!context) {
    bitmap.close();
    throw new Error("Could not prepare an image for storage-saver backup.");
  }
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) => {
    canvas.toBlob((result) => {
      if (result) resolve(result);
      else reject(new Error("Could not compress an image for backup."));
    }, "image/jpeg", 0.78);
  });
}

const LOOKS = [
  { id: "original", label: "Original", filter: "" },
  { id: "warm", label: "Warm", filter: "sepia(0.18) saturate(1.12)" },
  { id: "mono", label: "Mono", filter: "grayscale(1)" },
  { id: "vivid", label: "Vivid", filter: "saturate(1.4) contrast(1.08)" },
];

const initialEdit = {
  look: "original",
  brightness: 100,
  contrast: 100,
  saturation: 100,
  rotation: 0,
  flip: false,
};

function editFilter(edit) {
  const look = LOOKS.find((item) => item.id === edit.look)?.filter;
  return `brightness(${edit.brightness}%) contrast(${edit.contrast}%) saturate(${edit.saturation}%) ${look || ""}`;
}

async function renderEditedImage(src, edit) {
  const response = await fetch(src);
  if (!response.ok) throw new Error(`Could not load this photo for editing (${response.status}).`);
  const bitmap = await createImageBitmap(await response.blob());
  const rotated = Math.abs(edit.rotation % 180) === 90;
  const canvas = document.createElement("canvas");
  canvas.width = rotated ? bitmap.height : bitmap.width;
  canvas.height = rotated ? bitmap.width : bitmap.height;
  const context = canvas.getContext("2d");
  if (!context) {
    bitmap.close();
    throw new Error("Your browser could not prepare the photo editor.");
  }
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate((edit.rotation * Math.PI) / 180);
  context.scale(edit.flip ? -1 : 1, 1);
  context.filter = editFilter(edit);
  context.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
  bitmap.close();
  const outputType = response.headers.get("content-type") === "image/png" ? "image/png" : "image/jpeg";
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((result) => {
      if (result) resolve(result);
      else reject(new Error("Your browser could not save the edited photo."));
    }, outputType, 0.93);
  });
  return blob;
}

const starterPhotos = [
  { id: 1, src: image("photo-1470770841072-f978cf4d019e"), date: "October 18, 2025", title: "Alpine morning", place: "Lake Bled, Slovenia", people: ["You"], albums: ["travel"], type: "photo" },
  { id: 2, src: image("photo-1500530855697-b586d89ba3ee"), date: "October 18, 2025", title: "The long way home", place: "Julian Alps", people: [], albums: ["travel"], type: "photo" },
  { id: 3, src: image("photo-1470252649378-9c29740c9fa8"), date: "October 18, 2025", title: "Golden hour", place: "Lake Bled, Slovenia", people: ["Maya"], albums: ["travel"], type: "photo" },
  { id: 4, src: image("photo-1518837695005-2083093ee35b"), date: "October 12, 2025", title: "Salt in the air", place: "Big Sur, California", people: [], albums: ["coast"], type: "photo" },
  { id: 5, src: image("photo-1507525428034-b723cf961d3e"), date: "October 12, 2025", title: "Sunday at the beach", place: "Big Sur, California", people: ["Maya", "Leo"], albums: ["coast"], type: "photo" },
  { id: 6, src: image("photo-1519608487953-e999c86e7455"), date: "October 12, 2025", title: "Before the stars", place: "Big Sur, California", people: [], albums: ["coast"], type: "photo" },
  { id: 7, src: image("photo-1472214103451-9374bd1c798e"), date: "September 26, 2025", title: "A little greener", place: "Portland, Oregon", people: ["Leo"], albums: ["nature"], type: "photo" },
  { id: 8, src: image("photo-1441974231531-c6227db76b6e"), date: "September 26, 2025", title: "Into the woods", place: "Forest Park, Oregon", people: [], albums: ["nature"], type: "photo" },
  { id: 9, src: image("photo-1433086966358-54859d0ed716"), date: "September 26, 2025", title: "Chasing waterfalls", place: "Columbia River Gorge", people: ["Maya"], albums: ["nature"], type: "photo" },
  { id: 10, src: image("photo-1518837695005-2083093ee35b"), date: "August 04, 2025", title: "Blue on blue", place: "Oregon Coast", people: [], albums: ["coast"], type: "photo" },
  { id: 11, src: image("photo-1464822759023-fed622ff2c3b"), date: "August 04, 2025", title: "Up there", place: "Mount Hood, Oregon", people: ["Leo"], albums: ["nature"], type: "photo" },
  { id: 12, src: image("photo-1501785888041-af3ef285b470"), date: "August 04, 2025", title: "Our favorite view", place: "Crater Lake, Oregon", people: ["Maya", "Leo"], albums: ["nature"], type: "photo" },
  { id: 13, src: image("photo-1519681393784-d120267933ba"), date: "July 21, 2025", title: "Night sky", place: "Crater Lake, Oregon", people: [], albums: ["nature"], type: "photo" },
  { id: 14, src: image("photo-1470770841072-f978cf4d019e"), date: "July 21, 2025", title: "Summer somewhere", place: "Bend, Oregon", people: ["Maya"], albums: ["nature"], type: "photo" },
  { id: 15, src: image("photo-1490730141103-6cac27aaab94"), date: "July 21, 2025", title: "Soft mornings", place: "Bend, Oregon", people: [], albums: ["nature"], type: "photo" },
  { id: 16, src: image("photo-1500534623283-312aade485b7"), date: "June 09, 2025", title: "Wander a little", place: "Somewhere new", people: ["Leo"], albums: ["travel"], type: "photo" },
  { id: 17, src: image("photo-1500534314209-a25ddb2bd429"), date: "June 09, 2025", title: "Wide open", place: "Utah", people: [], albums: ["travel"], type: "photo" },
  { id: 18, src: image("photo-1469474968028-56623f02e42e"), date: "June 09, 2025", title: "Trail notes", place: "Zion National Park", people: [], albums: ["travel"], type: "photo" },
  { id: 19, src: image("photo-1500534314209-a25ddb2bd429"), date: "May 16, 2025", title: "Desert days", place: "Joshua Tree, California", people: ["Maya"], type: "photo" },
  { id: 20, src: image("photo-1470770841072-f978cf4d019e"), date: "May 16, 2025", title: "The quiet part", place: "Joshua Tree, California", people: [], type: "photo" },
];

const initialAlbums = [
  { id: "favorites", title: "Favorites", smart: true, cover: starterPhotos[2].src },
  { id: "camera", title: "Camera", smart: true, cover: starterPhotos[0].src },
  { id: "travel", title: "Weekend wanderings", cover: starterPhotos[1].src },
  { id: "coast", title: "Coast to coast", cover: starterPhotos[4].src },
  { id: "nature", title: "Little moments outside", cover: starterPhotos[7].src },
];

const navItems = [
  { id: "photos", label: "Photos", icon: Image },
  { id: "memories", label: "Memories", icon: Sparkles },
  { id: "sharing", label: "Sharing", icon: Users },
];

function App() {
  const [photos, setPhotos] = useState(starterPhotos);
  const [albums, setAlbums] = useState(initialAlbums);
  const [personNames, setPersonNames] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("photos-person-names") || "{}");
    } catch {
      return {};
    }
  });
  const [view, setView] = useState("photos");
  const [activePersonId, setActivePersonId] = useState(null);
  const [peopleSort, setPeopleSort] = useState("count");
  const [selectedPersonIds, setSelectedPersonIds] = useState([]);
  const [editingPersonId, setEditingPersonId] = useState(null);
  const [personNameDraft, setPersonNameDraft] = useState("");
  const [faceScan, setFaceScan] = useState({ running: false, completed: 0, total: 0 });
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [activePhoto, setActivePhoto] = useState(null);
  const [selected, setSelected] = useState([]);
  const [creatingAlbum, setCreatingAlbum] = useState(false);
  const [albumName, setAlbumName] = useState("");
  const [editingAlbumId, setEditingAlbumId] = useState(null);
  const [albumPickerOpen, setAlbumPickerOpen] = useState(false);
  const [photoPickerOpen, setPhotoPickerOpen] = useState(false);
  const [pickerSelected, setPickerSelected] = useState([]);
  const [albumActionsOpen, setAlbumActionsOpen] = useState(false);
  const [deleteAlbumId, setDeleteAlbumId] = useState(null);
  const [activeAlbum, setActiveAlbum] = useState(null);
  const [notice, setNotice] = useState("");
  const [undoAction, setUndoAction] = useState(null);
  const [menuPhoto, setMenuPhoto] = useState(null);
  const [filter, setFilter] = useState("all");
  const [sideOpen, setSideOpen] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [detailsEditing, setDetailsEditing] = useState(false);
  const [detailsDraft, setDetailsDraft] = useState({ title: "", date: "", place: "" });
  const [showPeople, setShowPeople] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editDraft, setEditDraft] = useState(initialEdit);
  const [savingEdit, setSavingEdit] = useState(false);
  const [storageReady, setStorageReady] = useState(false);
  const [slideshowPlaying, setSlideshowPlaying] = useState(false);
  const [backupSettings, setBackupSettings] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("photos-backup-settings") || "null") || {
        enabled: false,
        autoBackup: false,
        includeVideos: true,
        wifiOnly: true,
        quality: "original",
        lastBackupAt: null,
      };
    } catch {
      return { enabled: false, autoBackup: false, includeVideos: true, wifiOnly: true, quality: "original", lastBackupAt: null };
    }
  });
  const [backupRunning, setBackupRunning] = useState(false);
  const [backupProgress, setBackupProgress] = useState({ completed: 0, total: 0 });
  const [driveClientId, setDriveClientId] = useState(() => localStorage.getItem("photos-drive-client-id") || "");
  const [driveConnected, setDriveConnected] = useState(false);
  const [driveFolderId, setDriveFolderId] = useState(() => localStorage.getItem("photos-drive-folder-id") || "");
  const [supabaseSession, setSupabaseSession] = useState(null);
  const [supabaseAuthReady, setSupabaseAuthReady] = useState(false);
  const [supabaseAuthMode, setSupabaseAuthMode] = useState("signin");
  const [supabaseEmail, setSupabaseEmail] = useState("");
  const [supabasePassword, setSupabasePassword] = useState("");
  const [supabaseAuthBusy, setSupabaseAuthBusy] = useState(false);
  const [supabaseSyncRunning, setSupabaseSyncRunning] = useState(false);
  const [supabaseSyncProgress, setSupabaseSyncProgress] = useState({ completed: 0, total: 0 });
  const [supabaseLastSyncAt, setSupabaseLastSyncAt] = useState(null);
  const [uploadMenu, setUploadMenu] = useState(false);
  const [afterDark, setAfterDark] = useState(() => localStorage.getItem("photos-theme") === "after-dark");
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [sortMode, setSortMode] = useState("auto");
  const [fullScreenUpload, setFullScreenUpload] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [zoomLevel, setZoomLevel] = useState(1);
  const [viewerImageSize, setViewerImageSize] = useState(null);
  const fileInput = useRef(null);
  const searchInput = useRef(null);
  const dragDepth = useRef(0);
  const driveToken = useRef(null);
  const supabaseSyncRunningRef = useRef(false);
  const backupRunningRef = useRef(false);
  const autoBackupAttemptRef = useRef("");
  const faceScanRunningRef = useRef(false);
  const photoSyncSnapshotRef = useRef(new Map());
  const albumSyncSnapshotRef = useRef(new Map());

  useEffect(() => {
    let cancelled = false;
    loadLibrary().then((savedLibrary) => {
      if (cancelled || !savedLibrary) return;
      photoSyncSnapshotRef.current = new Map(savedLibrary.photos.map((photo) => [
        String(photo.id),
        { signature: photoSyncSignature(photo), syncUpdatedAt: photo.syncUpdatedAt },
      ]));
      albumSyncSnapshotRef.current = new Map(savedLibrary.albums.map((album) => [
        String(album.id),
        { signature: albumSyncSignature(album), syncUpdatedAt: album.syncUpdatedAt },
      ]));
      setPhotos(savedLibrary.photos);
      setAlbums(savedLibrary.albums);
    }).catch((error) => {
      if (!cancelled) setNotice(error instanceof Error ? error.message : "Could not load your saved library.");
    }).finally(() => {
      if (!cancelled) setStorageReady(true);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!storageReady) return;
    const changedTimestamps = new Map();
    photos.forEach((photo) => {
      const id = String(photo.id);
      const signature = photoSyncSignature(photo);
      const previous = photoSyncSnapshotRef.current.get(id);
      const syncUpdatedAt = previous && previous.signature === signature
        ? previous.syncUpdatedAt || photo.syncUpdatedAt || Date.now()
        : Date.now();
      photoSyncSnapshotRef.current.set(id, { signature, syncUpdatedAt });
      if (photo.syncUpdatedAt !== syncUpdatedAt) changedTimestamps.set(id, syncUpdatedAt);
    });
    if (changedTimestamps.size) {
      setPhotos((current) => current.map((photo) => {
        const syncUpdatedAt = changedTimestamps.get(String(photo.id));
        return syncUpdatedAt ? { ...photo, syncUpdatedAt } : photo;
      }));
    }
  }, [photos, storageReady]);

  useEffect(() => {
    if (!storageReady) return;
    const changedTimestamps = new Map();
    albums.forEach((album) => {
      const id = String(album.id);
      const signature = albumSyncSignature(album);
      const previous = albumSyncSnapshotRef.current.get(id);
      const syncUpdatedAt = previous && previous.signature === signature
        ? previous.syncUpdatedAt || album.syncUpdatedAt || Date.now()
        : Date.now();
      albumSyncSnapshotRef.current.set(id, { signature, syncUpdatedAt });
      if (album.syncUpdatedAt !== syncUpdatedAt) changedTimestamps.set(id, syncUpdatedAt);
    });
    if (changedTimestamps.size) {
      setAlbums((current) => current.map((album) => {
        const syncUpdatedAt = changedTimestamps.get(String(album.id));
        return syncUpdatedAt ? { ...album, syncUpdatedAt } : album;
      }));
    }
  }, [albums, storageReady]);

  useEffect(() => {
    if (!storageReady) return undefined;
    const timer = window.setTimeout(() => {
      saveLibrary(photos, albums).catch((error) => {
        setNotice(error instanceof Error ? error.message : "Could not save your photo library.");
      });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [photos, albums, storageReady]);

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) {
      setSupabaseAuthReady(true);
      return undefined;
    }

    let active = true;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (active) setSupabaseSession(session);
    });
    supabase.auth.getSession().then(({ data, error }) => {
      if (error) throw error;
      if (active) setSupabaseSession(data.session);
    }).catch((error) => {
      if (active) setNotice(error instanceof Error ? error.message : "Could not restore your Supabase session.");
    }).finally(() => {
      if (active) setSupabaseAuthReady(true);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    localStorage.setItem("photos-theme", afterDark ? "after-dark" : "light");
  }, [afterDark]);

  useEffect(() => {
    localStorage.setItem("photos-person-names", JSON.stringify(personNames));
  }, [personNames]);

  useEffect(() => {
    localStorage.setItem("photos-backup-settings", JSON.stringify(backupSettings));
  }, [backupSettings]);

  useEffect(() => {
    const clientId = driveClientId.trim();
    if (clientId) localStorage.setItem("photos-drive-client-id", clientId);
    else localStorage.removeItem("photos-drive-client-id");
  }, [driveClientId]);

  useEffect(() => {
    if (view !== "backup" || !driveClientId.trim()) return undefined;
    let active = true;
    loadGoogleIdentity().catch((error) => {
      if (active) setNotice(error instanceof Error ? error.message : "Could not load Google sign-in.");
    });
    return () => { active = false; };
  }, [view, driveClientId]);

  const visiblePhotos = useMemo(() => {
    let list = [...photos];
    if (view === "favorites") list = list.filter((p) => p.favorite);
    if (view === "archive") list = list.filter((p) => p.archived);
    if (view === "trash") list = list.filter((p) => p.trashed);
    if (view === "search") list = list.filter((p) => !p.trashed);
    if (view === "person") {
      list = list.filter((photo) => !photo.trashed && (photo.faces || []).some((face) => face.personId === activePersonId));
    }
    if (view === "album" && activeAlbum) {
      if (activeAlbum.id === "favorites") list = list.filter((p) => p.favorite);
      else if (activeAlbum.id === "camera") list = list.filter((p) => !p.archived && !p.trashed);
      else list = list.filter((p) => (p.albums || []).includes(activeAlbum.id));
    }
    if (view === "photos" || view === "album") list = list.filter((p) => !p.archived && !p.trashed);
    if (query.trim()) {
      const q = query.toLowerCase();
      list = list.filter((p) => `${p.title} ${p.place} ${p.date} ${(p.people || []).join(" ")}`.toLowerCase().includes(q));
    }
    if (filter === "videos") list = list.filter((p) => p.type === "video");
    if (filter === "favorites") list = list.filter((p) => p.favorite);
    if (sortMode !== "auto") {
      list.sort((a, b) => {
        if (sortMode === "oldest") return new Date(a.date) - new Date(b.date);
        if (sortMode === "name") return a.title.localeCompare(b.title);
        if (sortMode === "place") return a.place.localeCompare(b.place);
        return 0;
      });
    } else {
      list.sort((a, b) => new Date(b.date) - new Date(a.date));
    }
    return list;
  }, [photos, view, activeAlbum, activePersonId, query, filter, sortMode]);

  const peopleGroups = useMemo(() => {
    const groups = new Map();
    photos.forEach((photo) => {
      if (photo.trashed) return;
      (photo.faces || []).forEach((face) => {
        if (!face.personId || !Array.isArray(face.embedding)) return;
        if (!groups.has(face.personId)) {
          groups.set(face.personId, {
            id: face.personId,
            name: personNames[face.personId] || `Person ${groups.size + 1}`,
            photoIds: new Set(),
            photoCount: 0,
            latestDate: "",
            latestTimestamp: 0,
            avatarSrc: photo.src,
            avatarPosition: face.boxRaw
              ? `${(face.boxRaw[0] + face.boxRaw[2] / 2) * 100}% ${(face.boxRaw[1] + face.boxRaw[3] / 2) * 100}%`
              : "center",
          });
        }
        const group = groups.get(face.personId);
        if (!group.photoIds.has(photo.id)) {
          group.photoIds.add(photo.id);
          group.photoCount += 1;
          const timestamp = Date.parse(photo.date) || 0;
          if (timestamp > group.latestTimestamp) {
            group.latestTimestamp = timestamp;
            group.latestDate = photo.date;
          }
        }
      });
    });
    return [...groups.values()].sort((a, b) => {
      if (peopleSort === "name") return a.name.localeCompare(b.name);
      if (peopleSort === "recent") return b.latestTimestamp - a.latestTimestamp;
      return b.photoCount - a.photoCount || a.name.localeCompare(b.name);
    });
  }, [photos, personNames, peopleSort]);

  const photosToScan = photos.filter((photo) => !photo.trashed && photo.type !== "video" && photo.fileBlob && !photo.faceAnalyzedAt);
  const hasFaceData = photos.some((photo) => photo.faceAnalyzedAt || (photo.faces || []).length > 0);

  const groupedPhotos = useMemo(() => {
    const groups = new Map();
    visiblePhotos.forEach((photo) => {
      if (!groups.has(photo.date)) groups.set(photo.date, []);
      groups.get(photo.date).push(photo);
    });
    return [...groups.entries()];
  }, [visiblePhotos]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => {
      setNotice("");
      setUndoAction(null);
    }, 2600);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    setZoomLevel(1);
    setViewerImageSize(null);
  }, [activePhoto?.id]);

  useEffect(() => {
    if (!activePhoto || !slideshowPlaying || editorOpen || visiblePhotos.length < 2) {
      if (slideshowPlaying && visiblePhotos.length < 2) setSlideshowPlaying(false);
      return undefined;
    }
    const timer = window.setTimeout(() => stepPhoto(1), 3500);
    return () => window.clearTimeout(timer);
  }, [activePhoto, slideshowPlaying, editorOpen, visiblePhotos]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchInput.current?.focus();
      }
      if (event.key === "Escape") {
        if (editorOpen) setEditorOpen(false);
        else {
          setActivePhoto(null);
          setSlideshowPlaying(false);
        }
        setCreatingAlbum(false);
        setEditingAlbumId(null);
        setAlbumPickerOpen(false);
        setPhotoPickerOpen(false);
        setPickerSelected([]);
        setAlbumActionsOpen(false);
        setDeleteAlbumId(null);
        setMenuPhoto(null);
        setFullScreenUpload(false);
        setSortMenuOpen(false);
      }
      if (activePhoto && !editorOpen && event.key === "ArrowRight") stepPhoto(1);
      if (activePhoto && !editorOpen && event.key === "ArrowLeft") stepPhoto(-1);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activePhoto, visiblePhotos, editorOpen]);

  function handleDragEnter(event) {
    if (!Array.from(event.dataTransfer.types || []).includes("Files")) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragActive(true);
  }

  function handleDragOver(event) {
    if (Array.from(event.dataTransfer.types || []).includes("Files")) event.preventDefault();
  }

  function handleDragLeave(event) {
    if (!Array.from(event.dataTransfer.types || []).includes("Files")) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragActive(false);
  }

  function handleDrop(event) {
    if (!Array.from(event.dataTransfer.types || []).includes("Files")) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragActive(false);
    uploadFiles(event.dataTransfer.files);
  }

  function stepPhoto(direction) {
    if (!activePhoto || !visiblePhotos.length) return;
    const index = visiblePhotos.findIndex((photo) => photo.id === activePhoto.id);
    const next = (index + direction + visiblePhotos.length) % visiblePhotos.length;
    openPhoto(visiblePhotos[next]);
  }

  function openPhoto(photo) {
    setZoomLevel(1);
    setViewerImageSize(null);
    setDetailsEditing(false);
    setActivePhoto(photo);
  }

  function startEditingPhotoDetails() {
    if (!currentPhoto) return;
    const date = new Date(currentPhoto.date);
    const localDate = Number.isNaN(date.getTime()) ? "" : [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, "0"),
      String(date.getDate()).padStart(2, "0"),
    ].join("-");
    setDetailsDraft({
      title: currentPhoto.title,
      date: localDate,
      place: currentPhoto.place || "",
    });
    setDetailsEditing(true);
  }

  function savePhotoDetails(event) {
    event.preventDefault();
    if (!currentPhoto || !detailsDraft.title.trim() || !detailsDraft.date) return;
    const dateTaken = new Date(`${detailsDraft.date}T12:00:00`);
    const updatedPhoto = {
      ...currentPhoto,
      title: detailsDraft.title.trim(),
      date: new Intl.DateTimeFormat("en-US", { month: "long", day: "2-digit", year: "numeric" }).format(dateTaken),
      place: detailsDraft.place.trim(),
    };
    setPhotos((current) => current.map((photo) => photo.id === updatedPhoto.id ? updatedPhoto : photo));
    setActivePhoto(updatedPhoto);
    setDetailsEditing(false);
    setNotice("Photo details saved");
  }

  function navigate(nextView) {
    setView(nextView);
    setActiveAlbum(null);
    if (nextView !== "person") setActivePersonId(null);
    setSelected([]);
    setQuery("");
    setFilter("all");
    setSideOpen(false);
  }

  async function scanForFaces() {
    if (faceScanRunningRef.current) return;
    if (!photosToScan.length) {
      setNotice("There are no new uploaded photos to scan.");
      return;
    }

    faceScanRunningRef.current = true;
    setFaceScan({ running: true, completed: 0, total: photosToScan.length });
    const knownFaces = photos.flatMap((photo) => (photo.faces || [])
      .filter((face) => face.personId && Array.isArray(face.embedding))
      .map((face) => ({ personId: face.personId, embedding: face.embedding })));
    const failures = [];
    let analyzedCount = 0;

    try {
      const human = await loadFaceEngine();
      for (let index = 0; index < photosToScan.length; index += 1) {
        const photo = photosToScan[index];
        try {
          const bitmap = await createImageBitmap(photo.fileBlob);
          let detections;
          try {
            detections = (await human.detect(bitmap)).face;
          } finally {
            bitmap.close();
          }

          const faces = detections
            .filter((face) => Array.isArray(face.embedding) && face.embedding.length > 0)
            .map((face) => {
              let bestMatch = null;
              let bestSimilarity = 0;
              knownFaces.forEach((knownFace) => {
                const similarity = human.match.similarity(face.embedding, knownFace.embedding);
                if (similarity > bestSimilarity) {
                  bestSimilarity = similarity;
                  bestMatch = knownFace.personId;
                }
              });
              const personId = bestSimilarity >= 0.62 && bestMatch
                ? bestMatch
                : `person-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
              const savedFace = {
                personId,
                embedding: Array.from(face.embedding),
                boxRaw: Array.isArray(face.boxRaw) ? Array.from(face.boxRaw) : null,
              };
              knownFaces.push({ personId, embedding: savedFace.embedding });
              return savedFace;
            });

          setPhotos((current) => current.map((item) => item.id === photo.id
            ? { ...item, faces, faceAnalyzedAt: Date.now() }
            : item));
          analyzedCount += 1;
        } catch (error) {
          failures.push(`${photo.title}: ${error instanceof Error ? error.message : "analysis failed"}`);
        }
        setFaceScan((current) => ({ ...current, completed: index + 1 }));
      }

      setNotice(failures.length
        ? `${analyzedCount} photos scanned; ${failures.length} could not be analyzed. ${failures[0]}`
        : `${analyzedCount} ${analyzedCount === 1 ? "photo" : "photos"} scanned on this device.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not load the local face models.");
    } finally {
      faceScanRunningRef.current = false;
      setFaceScan((current) => ({ ...current, running: false }));
    }
  }

  function renamePerson(personId) {
    const person = peopleGroups.find((group) => group.id === personId);
    if (!person) return;
    setPersonNameDraft(person.name);
    setEditingPersonId(personId);
  }

  function savePersonName(personId) {
    const name = personNameDraft.trim();
    if (!name) {
      setNotice("Enter a name for this person.");
      return;
    }
    setPersonNames((current) => ({ ...current, [personId]: name.slice(0, 40) }));
    setEditingPersonId(null);
    setNotice("Person name saved on this device.");
  }

  function togglePersonSelection(personId) {
    setSelectedPersonIds((current) => current.includes(personId)
      ? current.filter((id) => id !== personId)
      : [...current, personId]);
  }

  function mergeSelectedPeople() {
    const selectedGroups = selectedPersonIds
      .map((id) => peopleGroups.find((person) => person.id === id))
      .filter(Boolean);
    if (selectedGroups.length < 2) {
      setNotice("Select at least two people to merge.");
      return;
    }

    const [target, ...sources] = selectedGroups;
    const sourceIds = new Set(sources.map((person) => person.id));
    setPhotos((current) => current.map((photo) => {
      if (!(photo.faces || []).some((face) => sourceIds.has(face.personId))) return photo;
      return {
        ...photo,
        faces: photo.faces.map((face) => sourceIds.has(face.personId)
          ? { ...face, personId: target.id }
          : face),
      };
    }));
    setPersonNames((current) => {
      const next = { ...current };
      sourceIds.forEach((id) => delete next[id]);
      return next;
    });
    setSelectedPersonIds([]);
    setNotice(`${sources.length} ${sources.length === 1 ? "group" : "groups"} merged into ${target.name}.`);
  }

  function clearFaceData() {
    if (!window.confirm("Remove all locally stored face groups and face descriptors? Your photos will not be deleted.")) return;
    setPhotos((current) => current.map((photo) => {
      const cleanPhoto = { ...photo };
      delete cleanPhoto.faces;
      delete cleanPhoto.faceAnalyzedAt;
      return cleanPhoto;
    }));
    setPersonNames({});
    setEditingPersonId(null);
    setSelectedPersonIds([]);
    setActivePersonId(null);
    setNotice("Local face data removed.");
  }

  async function submitSupabaseAuth(mode) {
    if (!supabase) {
      setNotice("Supabase is not configured for this build.");
      return;
    }
    const email = supabaseEmail.trim();
    if (!email || !supabasePassword) {
      setNotice("Enter your email and password.");
      return;
    }

    setSupabaseAuthBusy(true);
    try {
      const result = mode === "signup"
        ? await supabase.auth.signUp({
          email,
          password: supabasePassword,
          options: { emailRedirectTo: window.location.origin },
        })
        : await supabase.auth.signInWithPassword({ email, password: supabasePassword });
      if (result.error) throw result.error;
      setSupabasePassword("");
      setNotice(mode === "signup" && !result.data.session
        ? "Account created. Check your email to confirm it, then sign in."
        : "Signed in to Supabase. Use Sync now to sync this library.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not authenticate with Supabase.");
    } finally {
      setSupabaseAuthBusy(false);
    }
  }

  async function signOutSupabase() {
    if (!supabase) return;
    setSupabaseAuthBusy(true);
    try {
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
      setSupabaseSession(null);
      setNotice("Signed out. Your local library remains on this device.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not sign out of Supabase.");
    } finally {
      setSupabaseAuthBusy(false);
    }
  }

  async function syncSupabaseLibrary() {
    if (!supabase) {
      setNotice("Supabase is not configured for this build.");
      return;
    }
    const userId = supabaseSession?.user?.id;
    if (!userId) {
      setNotice("Sign in to Supabase before syncing.");
      return;
    }
    if (supabaseSyncRunningRef.current) return;

    supabaseSyncRunningRef.current = true;
    setSupabaseSyncRunning(true);
    setSupabaseSyncProgress({ completed: 0, total: 0 });
    try {
      const pageSize = 500;
      const remoteRows = [];
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await supabase
          .from("photo_library_items")
          .select("item_type,item_id,metadata,updated_at")
          .eq("user_id", userId)
          .order("item_type")
          .order("item_id")
          .range(offset, offset + pageSize - 1);
        if (error) throw error;
        remoteRows.push(...data);
        if (data.length < pageSize) break;
      }

      const remotePhotos = new Map();
      const remoteAlbums = new Map();
      remoteRows.forEach((row) => {
        if (!row.metadata || typeof row.metadata !== "object") return;
        const item = {
          ...row.metadata,
          syncUpdatedAt: Number(row.metadata.syncUpdatedAt || Date.parse(row.updated_at) || 0),
        };
        if (row.item_type === "photo") remotePhotos.set(String(row.item_id), item);
        if (row.item_type === "album") remoteAlbums.set(String(row.item_id), item);
      });

      const localPhotos = new Map(photos.filter(isSupabasePhoto).map((photo) => [String(photo.id), photo]));
      const photoIds = new Set([...localPhotos.keys(), ...remotePhotos.keys()]);
      const localAlbums = new Map(albums.filter((album) => !album.smart).map((album) => [String(album.id), album]));
      const albumIds = new Set([...localAlbums.keys(), ...remoteAlbums.keys()]);
      const total = photoIds.size + albumIds.size;
      setSupabaseSyncProgress({ completed: 0, total });

      const resolvedPhotos = [];
      let completed = 0;
      for (const id of photoIds) {
        const local = localPhotos.get(id);
        const remote = remotePhotos.get(id);
        const localTimestamp = Number(local?.syncUpdatedAt || 0);
        const remoteTimestamp = Number(remote?.syncUpdatedAt || 0);
        const localIsNewer = Boolean(local && (!remote || localTimestamp >= remoteTimestamp));
        const photo = { ...(localIsNewer ? local : remote) };
        const remotePath = typeof remote?.supabasePath === "string" ? remote.supabasePath : "";
        let storagePath = typeof local?.supabasePath === "string" && local.supabasePath
          ? local.supabasePath
          : remotePath;
        let fileBlob = local?.fileBlob || null;

        if (localIsNewer && local?.fileBlob) {
          storagePath = storagePath || `${userId}/${encodeURIComponent(id)}`;
          const { error } = await supabase.storage
            .from(SUPABASE_MEDIA_BUCKET)
            .upload(storagePath, local.fileBlob, {
              upsert: true,
              contentType: local.fileBlob.type || "application/octet-stream",
              cacheControl: "3600",
            });
          if (error) throw error;
          fileBlob = local.fileBlob;
        } else if (storagePath) {
          if (!storagePath.startsWith(`${userId}/`)) {
            throw new Error("A cloud photo points outside your private account storage.");
          }
          if (!local?.fileBlob || local.supabasePath !== storagePath) {
            const { data, error } = await supabase.storage.from(SUPABASE_MEDIA_BUCKET).download(storagePath);
            if (error) throw error;
            fileBlob = data;
          }
        } else if (local?.fileBlob) {
          storagePath = `${userId}/${encodeURIComponent(id)}`;
          const { error } = await supabase.storage
            .from(SUPABASE_MEDIA_BUCKET)
            .upload(storagePath, local.fileBlob, {
              upsert: true,
              contentType: local.fileBlob.type || "application/octet-stream",
              cacheControl: "3600",
            });
          if (error) throw error;
          fileBlob = local.fileBlob;
        } else {
          throw new Error(`“${photo.title || "A library item"}” has no local media or Supabase Storage path.`);
        }

        if (!fileBlob) throw new Error(`Could not load media for “${photo.title || "A library item"}”.`);
        photo.supabasePath = storagePath;
        photo.syncUpdatedAt = Number(photo.syncUpdatedAt || localTimestamp || remoteTimestamp || Date.now());
        photo.fileBlob = fileBlob;
        photo.src = local?.fileBlob && fileBlob === local.fileBlob
          ? local.src
          : URL.createObjectURL(fileBlob);
        if (local?.faces?.length && !photo.faces) {
          photo.faces = local.faces;
          photo.faceAnalyzedAt = local.faceAnalyzedAt;
        }
        if (local?.driveFileId && !photo.driveFileId) photo.driveFileId = local.driveFileId;
        resolvedPhotos.push(photo);
        completed += 1;
        setSupabaseSyncProgress({ completed, total });
      }

      const mergedAlbums = [];
      for (const id of albumIds) {
        const local = localAlbums.get(id);
        const remote = remoteAlbums.get(id);
        const localTimestamp = Number(local?.syncUpdatedAt || 0);
        const remoteTimestamp = Number(remote?.syncUpdatedAt || 0);
        const album = { ...(local && (!remote || localTimestamp >= remoteTimestamp) ? local : remote) };
        album.syncUpdatedAt = Number(album.syncUpdatedAt || localTimestamp || remoteTimestamp || Date.now());
        mergedAlbums.push(album);
        completed += 1;
        setSupabaseSyncProgress({ completed, total });
      }

      const resolvedById = new Map(resolvedPhotos.map((photo) => [String(photo.id), photo]));
      const albumsWithCovers = mergedAlbums.map((album) => ({
        ...album,
        cover: album.coverPhotoId
          ? resolvedById.get(String(album.coverPhotoId))?.src || album.cover || ""
          : album.cover,
      }));
      const rows = [
        ...resolvedPhotos.map((photo) => ({
          user_id: userId,
          item_type: "photo",
          item_id: String(photo.id),
          metadata: toSupabasePhoto(photo),
          updated_at: new Date().toISOString(),
        })),
        ...albumsWithCovers.map((album) => ({
          user_id: userId,
          item_type: "album",
          item_id: String(album.id),
          metadata: toCloudAlbum(album, resolvedPhotos),
          updated_at: new Date().toISOString(),
        })),
      ];

      for (let offset = 0; offset < rows.length; offset += 100) {
        const { error } = await supabase
          .from("photo_library_items")
          .upsert(rows.slice(offset, offset + 100), { onConflict: "user_id,item_type,item_id" });
        if (error) throw error;
      }

      photoSyncSnapshotRef.current = new Map(resolvedPhotos.map((photo) => [
        String(photo.id),
        { signature: photoSyncSignature(photo), syncUpdatedAt: photo.syncUpdatedAt },
      ]));
      albumSyncSnapshotRef.current = new Map(albumsWithCovers.map((album) => [
        String(album.id),
        { signature: albumSyncSignature(album), syncUpdatedAt: album.syncUpdatedAt },
      ]));
      setPhotos((current) => [
        ...current.filter((photo) => !isSupabasePhoto(photo)),
        ...resolvedPhotos,
      ]);
      setAlbums((current) => [
        ...current.filter((album) => album.smart),
        ...albumsWithCovers,
      ]);
      const lastSyncAt = new Date().toISOString();
      setSupabaseLastSyncAt(lastSyncAt);
      setNotice(`${resolvedPhotos.length} ${resolvedPhotos.length === 1 ? "item" : "items"} synced with Supabase. Media is private to this account.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Supabase library sync failed.");
    } finally {
      supabaseSyncRunningRef.current = false;
      setSupabaseSyncRunning(false);
    }
  }

  async function connectGoogleDrive() {
    const clientId = driveClientId.trim();
    if (!clientId) {
      setNotice("Enter your Google OAuth client ID before connecting.");
      return;
    }
    if (!clientId.endsWith(".apps.googleusercontent.com")) {
      setNotice("That does not look like a Google OAuth client ID.");
      return;
    }
    try {
      const token = await requestDriveToken(clientId, "select_account");
      driveToken.current = token;
      setDriveConnected(true);
      setBackupSettings((current) => ({ ...current, enabled: true }));
      setNotice("Google Drive connected for this browser session.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not connect Google Drive.");
    }
  }

  async function disconnectGoogleDrive() {
    const token = driveToken.current?.accessToken;
    if (token) {
      try {
        const google = await loadGoogleIdentity();
        await new Promise((resolve) => google.accounts.oauth2.revoke(token, resolve));
      } catch (error) {
        setNotice(error instanceof Error ? error.message : "Could not revoke Google Drive access.");
        return;
      }
    }
    driveToken.current = null;
    setDriveConnected(false);
    setBackupSettings((current) => ({ ...current, enabled: false }));
    setNotice("Google Drive disconnected from this browser.");
  }

  async function backupToGoogleDrive({ pendingOnly = false, automatic = false } = {}) {
    if (backupRunningRef.current) return;
    if (!backupSettings.enabled) {
      setNotice("Turn on Google Drive backup first.");
      return;
    }
    if (backupSettings.wifiOnly && navigator.connection?.type === "cellular") {
      setNotice("Backup paused because your browser detected a mobile-data connection.");
      return;
    }
    if (!driveClientId.trim()) {
      setNotice("Add a Google OAuth client ID to connect Drive.");
      return;
    }
    const eligible = photos.filter((photo) => (
      !photo.trashed
      && photo.fileBlob
      && (backupSettings.includeVideos || photo.type !== "video")
      && (!pendingOnly || !photo.driveFileId)
    ));
    if (!eligible.length) {
      if (!automatic) setNotice("There are no locally uploaded photos or videos ready to back up.");
      return;
    }

    backupRunningRef.current = true;
    setBackupRunning(true);
    setBackupProgress({ completed: 0, total: eligible.length });
    try {
      let token = driveToken.current;
      if (!token || token.expiresAt < Date.now() + 60_000) {
        if (automatic) {
          driveToken.current = null;
          setDriveConnected(false);
          setNotice("Reconnect Google Drive to resume automatic backup.");
          return;
        }
        token = await requestDriveToken(driveClientId.trim());
        driveToken.current = token;
        setDriveConnected(true);
      }
      const folderId = await getDriveFolder(token.accessToken, driveFolderId);
      setDriveFolderId(folderId);
      localStorage.setItem("photos-drive-folder-id", folderId);

      let completed = 0;
      const backedUpPhotos = new Map(photos.map((photo) => [String(photo.id), photo]));
      for (const photo of eligible) {
        const payload = await prepareDriveBlob(photo, backupSettings.quality);
        const uploaded = await createDriveUpload(token.accessToken, folderId, photo, payload);
        backedUpPhotos.set(String(photo.id), { ...photo, driveFileId: uploaded.id });
        setPhotos((current) => current.map((item) => item.id === photo.id
          ? { ...item, driveFileId: uploaded.id }
          : item));
        completed += 1;
        setBackupProgress({ completed, total: eligible.length });
      }
      const manifestFile = await findDriveManifest(token.accessToken, folderId);
      await uploadDriveManifest(token.accessToken, folderId, manifestFile?.id || null, {
        schemaVersion: 1,
        updatedAt: Date.now(),
        photos: [...backedUpPhotos.values()].filter(isCloudPhoto).map(toCloudPhoto),
        albums: albums
          .filter((album) => !album.smart)
          .map((album) => toCloudAlbum(album, [...backedUpPhotos.values()])),
      });
      const backedUpAt = new Date().toISOString();
      setBackupSettings((current) => ({ ...current, lastBackupAt: backedUpAt }));
      setNotice(`${completed} ${completed === 1 ? "item" : "items"} backed up and library sync file updated in Google Drive.`);
    } catch (error) {
      if (error.status === 401) {
        driveToken.current = null;
        setDriveConnected(false);
      }
      setNotice(error instanceof Error ? error.message : "Google Drive backup failed.");
    } finally {
      backupRunningRef.current = false;
      setBackupRunning(false);
    }
  }

  async function syncDriveLibrary() {
    if (backupRunningRef.current) return;
    if (!driveClientId.trim()) {
      setNotice("Add a Google OAuth client ID before syncing.");
      return;
    }

    backupRunningRef.current = true;
    setBackupRunning(true);
    setBackupProgress({ completed: 0, total: 0 });
    try {
      let token = driveToken.current;
      if (!token || token.expiresAt < Date.now() + 60_000) {
        token = await requestDriveToken(driveClientId.trim());
        driveToken.current = token;
        setDriveConnected(true);
      }

      const folderId = await getDriveFolder(token.accessToken, driveFolderId);
      setDriveFolderId(folderId);
      localStorage.setItem("photos-drive-folder-id", folderId);

      const manifestFile = await findDriveManifest(token.accessToken, folderId);
      const remoteManifest = await readDriveManifest(token.accessToken, manifestFile)
        || { schemaVersion: 1, photos: await listLegacyDrivePhotos(token.accessToken, folderId), albums: [] };
      const localCloudPhotos = photos.filter(isCloudPhoto);
      const localById = new Map(localCloudPhotos.map((photo) => [String(photo.id), photo]));
      const remoteById = new Map(remoteManifest.photos.map((photo) => [
        String(photo.id),
        { ...photo, syncUpdatedAt: photo.syncUpdatedAt || remoteManifest.updatedAt || 0 },
      ]));
      const ids = new Set([...localById.keys(), ...remoteById.keys()]);
      const resolvedPhotos = [];
      const albumsById = new Map();
      albums.filter((album) => !album.smart).forEach((album) => albumsById.set(String(album.id), album));
      remoteManifest.albums.forEach((remoteAlbum) => {
        const key = String(remoteAlbum.id);
        const localAlbum = albumsById.get(key);
        if (!localAlbum || Number(remoteAlbum.syncUpdatedAt || 0) > Number(localAlbum.syncUpdatedAt || 0)) {
          albumsById.set(key, remoteAlbum);
        }
      });

      setBackupProgress({ completed: 0, total: ids.size });
      let completed = 0;
      for (const id of ids) {
        const local = localById.get(id);
        const remote = remoteById.get(id);
        const localTimestamp = Number(local?.syncUpdatedAt || 0);
        const remoteTimestamp = Number(remote?.syncUpdatedAt || 0);
        const localIsNewer = Boolean(local && (!remote || localTimestamp >= remoteTimestamp));
        let photo = { ...(localIsNewer ? local : remote) };
        let fileBlob = local?.fileBlob || null;
        let downloadedMedia = false;

        if (localIsNewer && local?.fileBlob && (!remote || !remote.driveFileId)) {
          const payload = await prepareDriveBlob(local, backupSettings.quality);
          const uploaded = await createDriveUpload(
            token.accessToken,
            folderId,
            { ...local, driveFileId: remote?.driveFileId || local.driveFileId },
            payload,
          );
          photo = { ...photo, driveFileId: uploaded.id };
        } else if (remote?.driveFileId && !fileBlob) {
          fileBlob = await downloadDriveFile(token.accessToken, remote.driveFileId);
          downloadedMedia = true;
          photo = { ...photo, driveFileId: remote.driveFileId };
        }

        if (!photo.driveFileId && remote?.driveFileId) photo.driveFileId = remote.driveFileId;
        if (!photo.driveFileId && !fileBlob) {
          throw new Error(`“${photo.title || "A library item"}” has no local copy or Google Drive file.`);
        }
        photo.syncUpdatedAt = Number(photo.syncUpdatedAt || localTimestamp || remoteTimestamp || Date.now());
        photo.fileBlob = fileBlob;
        photo.src = downloadedMedia
          ? URL.createObjectURL(fileBlob)
          : local?.fileBlob ? local.src : photo.src || "";
        if (local?.faces?.length && !photo.faces) {
          photo.faces = local.faces;
          photo.faceAnalyzedAt = local.faceAnalyzedAt;
        }
        resolvedPhotos.push(photo);
        completed += 1;
        setBackupProgress({ completed, total: ids.size });
      }

      const resolvedById = new Map(resolvedPhotos.map((photo) => [String(photo.id), photo]));
      const mergedAlbums = [...albumsById.values()].map((album) => ({
        ...album,
        cover: album.coverPhotoId
          ? resolvedById.get(String(album.coverPhotoId))?.src || album.cover || ""
          : album.cover,
      }));
      const manifestAlbums = mergedAlbums.map((album) => toCloudAlbum(album, resolvedPhotos));
      photoSyncSnapshotRef.current = new Map(resolvedPhotos.map((photo) => [
        String(photo.id),
        { signature: photoSyncSignature(photo), syncUpdatedAt: photo.syncUpdatedAt },
      ]));
      albumSyncSnapshotRef.current = new Map(mergedAlbums.map((album) => [
        String(album.id),
        { signature: albumSyncSignature(album), syncUpdatedAt: album.syncUpdatedAt },
      ]));
      setPhotos((current) => [
        ...current.filter((photo) => !isCloudPhoto(photo)),
        ...resolvedPhotos,
      ]);
      setAlbums((current) => [
        ...current.filter((album) => album.smart),
        ...mergedAlbums,
      ]);

      const updatedManifest = {
        schemaVersion: 1,
        updatedAt: Date.now(),
        photos: resolvedPhotos.filter(isCloudPhoto).map(toCloudPhoto),
        albums: manifestAlbums,
      };
      await uploadDriveManifest(token.accessToken, folderId, manifestFile?.id || null, updatedManifest);
      const lastSyncAt = new Date().toISOString();
      setBackupSettings((current) => ({ ...current, lastSyncAt }));
      setNotice(`${resolvedPhotos.length} ${resolvedPhotos.length === 1 ? "item" : "items"} synced with Google Drive.`);
    } catch (error) {
      if (error.status === 401) {
        driveToken.current = null;
        setDriveConnected(false);
      }
      setNotice(error instanceof Error ? error.message : "Google Drive sync failed.");
    } finally {
      backupRunningRef.current = false;
      setBackupRunning(false);
    }
  }

  useEffect(() => {
    if (!storageReady) return;
    if (!backupSettings.enabled || !backupSettings.autoBackup || !driveConnected) {
      autoBackupAttemptRef.current = "";
      return;
    }

    const pending = photos.filter((photo) => (
      !photo.trashed
      && photo.fileBlob
      && !photo.driveFileId
      && (backupSettings.includeVideos || photo.type !== "video")
    ));
    if (!pending.length) {
      autoBackupAttemptRef.current = "";
      return;
    }
    if (backupRunning) return;

    const attemptKey = pending.map((photo) => photo.id).join(",");
    if (attemptKey === autoBackupAttemptRef.current) return;
    autoBackupAttemptRef.current = attemptKey;
    backupToGoogleDrive({ pendingOnly: true, automatic: true });
  }, [storageReady, backupSettings, driveConnected, photos, backupRunning]);

  function openAlbum(album) {
    setView("album");
    setActiveAlbum(album);
    setSelected([]);
    setQuery("");
    setSideOpen(false);
  }

  function toggleFavorite(id) {
    const photo = photos.find((item) => item.id === id);
    if (!photo) return;
    rememberPhotoFields([id], ["favorite"]);
    setPhotos((current) => current.map((p) => p.id === id ? { ...p, favorite: !p.favorite } : p));
    if (activePhoto?.id === id) setActivePhoto((p) => ({ ...p, favorite: !p.favorite }));
    setNotice(photo.favorite ? "Removed from favorites" : "Added to favorites");
  }

  function openEditor() {
    if (!currentPhoto || currentPhoto.type === "video") {
      setNotice("Photo editing is available for images");
      return;
    }
    setEditDraft({ ...initialEdit });
    setEditorOpen(true);
    setSlideshowPlaying(false);
    setShowInfo(false);
    setShowPeople(false);
  }

  async function saveEditedPhoto() {
    if (!currentPhoto || savingEdit) return;
    setSavingEdit(true);
    try {
      const editedBlob = await renderEditedImage(currentPhoto.src, editDraft);
      const editedPhoto = {
        ...currentPhoto,
        id: `edit-${Date.now()}`,
        title: `${currentPhoto.title} (edited)`,
        src: URL.createObjectURL(editedBlob),
        fileBlob: editedBlob,
        favorite: false,
        edited: true,
      };
      setPhotos((items) => [editedPhoto, ...items]);
      openPhoto(editedPhoto);
      setEditorOpen(false);
      setNotice("Edits saved");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not save your edits.");
    } finally {
      setSavingEdit(false);
    }
  }

  function toggleSelected(id) {
    setSelected((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
  }

  function rememberPhotoFields(ids, fields) {
    const selectedIds = new Set(ids);
    const previous = photos
      .filter((photo) => selectedIds.has(photo.id))
      .map((photo) => ({
        id: photo.id,
        values: Object.fromEntries(fields.map((field) => [field, photo[field]])),
      }));
    setUndoAction(() => () => {
      setPhotos((current) => current.map((photo) => {
        const saved = previous.find((item) => item.id === photo.id);
        return saved ? { ...photo, ...saved.values } : photo;
      }));
    });
  }

  function setPhotoFlag(id, flag, value = true) {
    rememberPhotoFields([id], [flag]);
    setPhotos((current) => current.map((p) => p.id === id ? { ...p, [flag]: value } : p));
    if (activePhoto?.id === id) setActivePhoto((p) => ({ ...p, [flag]: value }));
  }

  function removeSelected() {
    rememberPhotoFields(selected, ["trashed", "archived"]);
    setPhotos((current) => current.map((p) => selected.includes(p.id) ? { ...p, trashed: true, archived: false } : p));
    setNotice(`${selected.length} ${selected.length === 1 ? "photo" : "photos"} moved to trash`);
    setSelected([]);
  }

  function archiveSelected() {
    rememberPhotoFields(selected, ["archived"]);
    setPhotos((current) => current.map((p) => selected.includes(p.id) ? { ...p, archived: true } : p));
    setNotice(`${selected.length} ${selected.length === 1 ? "photo" : "photos"} archived`);
    setSelected([]);
  }

  function restoreSelected() {
    rememberPhotoFields(selected, ["trashed", "archived"]);
    setPhotos((current) => current.map((p) => selected.includes(p.id) ? { ...p, trashed: false, archived: false } : p));
    setNotice(`${selected.length} ${selected.length === 1 ? "photo" : "photos"} restored`);
    setSelected([]);
  }

  function deleteSelectedForever() {
    setPhotos((current) => current.filter((p) => !selected.includes(p.id)));
    setNotice(`${selected.length} ${selected.length === 1 ? "photo" : "photos"} permanently deleted`);
    setSelected([]);
  }

  function restorePhoto(id) {
    rememberPhotoFields([id], ["trashed", "archived"]);
    setPhotos((current) => current.map((p) => p.id === id ? { ...p, trashed: false, archived: false } : p));
    setNotice("Photo restored");
  }

  function createAlbum(event) {
    event.preventDefault();
    const title = albumName.trim();
    if (!title) return;
    const album = {
      id: `album-${Date.now()}`,
      title,
      cover: selected.length ? photos.find((p) => p.id === selected[0])?.src : photos[0]?.src,
    };
    setAlbums((current) => [...current, album]);
    if (selected.length) {
      setPhotos((current) => current.map((p) => selected.includes(p.id) ? { ...p, albums: [...(p.albums || []), album.id] } : p));
      setSelected([]);
    }
    setAlbumName("");
    setCreatingAlbum(false);
    openAlbum(album);
    setNotice("Album created");
  }

  function addSelectedToAlbum(album) {
    const photoIds = [...selected];
    setPhotos((current) => current.map((photo) => photoIds.includes(photo.id)
      ? { ...photo, albums: [...new Set([...(photo.albums || []), album.id])] }
      : photo));
    setSelected([]);
    setAlbumPickerOpen(false);
    setNotice(`${photoIds.length} ${photoIds.length === 1 ? "photo" : "photos"} added to ${album.title}`);
  }

  function removeSelectedFromAlbum() {
    if (!activeAlbum) return;
    const photoIds = [...selected];
    setPhotos((current) => current.map((photo) => photoIds.includes(photo.id)
      ? { ...photo, albums: (photo.albums || []).filter((id) => id !== activeAlbum.id) }
      : photo));
    setSelected([]);
    setNotice(`${photoIds.length} ${photoIds.length === 1 ? "photo" : "photos"} removed from album`);
  }

  function addPickedPhotosToAlbum() {
    if (!activeAlbum || !pickerSelected.length) return;
    const photoIds = [...pickerSelected];
    setPhotos((current) => current.map((photo) => photoIds.includes(photo.id)
      ? { ...photo, albums: [...new Set([...(photo.albums || []), activeAlbum.id])] }
      : photo));
    setPhotoPickerOpen(false);
    setPickerSelected([]);
    setNotice(`${photoIds.length} ${photoIds.length === 1 ? "photo" : "photos"} added to ${activeAlbum.title}`);
  }

  function renameAlbum(event) {
    event.preventDefault();
    const title = albumName.trim();
    if (!title || !editingAlbumId) return;
    const updatedAlbum = { ...albums.find((album) => album.id === editingAlbumId), title };
    setAlbums((current) => current.map((album) => album.id === editingAlbumId ? updatedAlbum : album));
    if (activeAlbum?.id === editingAlbumId) setActiveAlbum(updatedAlbum);
    setAlbumName("");
    setEditingAlbumId(null);
    setNotice("Album renamed");
  }

  function deleteAlbum() {
    const albumId = deleteAlbumId;
    if (!albumId) return;
    setAlbums((current) => current.filter((album) => album.id !== albumId));
    setPhotos((current) => current.map((photo) => ({
      ...photo,
      albums: (photo.albums || []).filter((id) => id !== albumId),
    })));
    if (activeAlbum?.id === albumId) {
      setView("photos");
      setActiveAlbum(null);
    }
    setDeleteAlbumId(null);
    setAlbumActionsOpen(false);
    setNotice("Album deleted. Photos remain in your library.");
  }

  function sharePhoto(photo = activePhoto) {
    if (!photo) return;
    const shareUrl = `${window.location.origin}/photo/${photo.id}`;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(shareUrl).then(() => setNotice("Share link copied")).catch(() => setNotice("Ready to share"));
    } else {
      setNotice("Share link copied");
    }
  }

  function downloadPhoto(photo) {
    if (!photo.fileBlob) return;
    const extension = photo.fileBlob.type.split("/")[1]?.split(";")[0] || "bin";
    const baseName = photo.edited || !photo.fileName
      ? `${photo.title}.${extension}`
      : photo.fileName;
    const filename = baseName.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_");
    const url = URL.createObjectURL(photo.fileBlob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice("Download started");
  }

  function uploadFiles(files) {
    const chosen = Array.from(files || []);
    const supported = chosen.filter((file) => file.type.startsWith("image/") || file.type.startsWith("video/"));
    if (!supported.length) {
      if (chosen.length) setNotice("Choose image or video files to upload");
      return;
    }
    const added = supported.map((file, index) => ({
      id: `upload-${Date.now()}-${index}`,
      src: URL.createObjectURL(file),
      fileBlob: file,
      fileName: file.name,
      title: file.name.replace(/\.[^.]+$/, ""),
      date: new Intl.DateTimeFormat("en-US", { month: "long", day: "2-digit", year: "numeric" }).format(file.lastModified ? new Date(file.lastModified) : new Date()),
      place: "Recently added",
      people: [],
      type: file.type.startsWith("video/") ? "video" : "photo",
    }));
    setPhotos((current) => [...added, ...current]);
    setView("photos");
    setActiveAlbum(null);
    setFullScreenUpload(false);
    setUploadMenu(false);
    setNotice(`${added.length} ${added.length === 1 ? "item" : "items"} added to your library`);
    if (fileInput.current) fileInput.current.value = "";
  }

  function heading() {
    if (view === "album") return activeAlbum?.title || "Album";
    if (view === "person") return peopleGroups.find((group) => group.id === activePersonId)?.name || "Person";
    return {
      photos: "Photos",
      memories: "Memories",
      sharing: "Sharing",
      favorites: "Favorites",
      archive: "Archive",
      trash: "Trash",
      utilities: "Utilities",
      backup: "Backup settings",
      people: "People & pets",
      places: "Places",
    }[view] || "Photos";
  }

  const isGallery = ["photos", "favorites", "archive", "trash", "album", "search", "person"].includes(view);
  const collectionCount = (id) => {
    if (id === "favorites") return photos.filter((p) => p.favorite && !p.trashed).length;
    return photos.filter((p) => (p.albums || []).includes(id) && !p.trashed).length;
  };
  const currentPhoto = activePhoto ? (photos.find((p) => p.id === activePhoto.id) || activePhoto) : null;
  const backupEligibleCount = photos.filter((photo) => !photo.trashed && photo.fileBlob && (backupSettings.includeVideos || photo.type !== "video")).length;
  const backupPendingCount = photos.filter((photo) => !photo.trashed && photo.fileBlob && !photo.driveFileId && (backupSettings.includeVideos || photo.type !== "video")).length;
  const viewerFitScale = viewerImageSize
    ? Math.min(1, (window.innerWidth - 180) / viewerImageSize.width, (window.innerHeight - 150) / viewerImageSize.height)
    : 1;
  const sortLabels = { auto: "Auto", oldest: "Oldest", name: "Name", place: "Location" };

  return (
    <div
      className={`app-shell ${afterDark ? "theme-after-dark" : ""}`}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <header className="topbar">
        <button className="icon-button mobile-menu" aria-label="Open menu" onClick={() => setSideOpen(!sideOpen)}><Menu size={21} /></button>
        <button className="brand" onClick={() => navigate("photos")} aria-label="Photos home">
          <span className="brand-mark"><span /><span /><span /><span /></span>
          <span>Photos</span>
        </button>
        <div className={`search-box ${searchOpen ? "search-focused" : ""}`}>
          <Search size={20} />
          <input
            ref={searchInput}
            value={query}
            onFocus={() => setSearchOpen(true)}
            onBlur={() => window.setTimeout(() => setSearchOpen(false), 180)}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") setView("search"); }}
            placeholder="Search your photos"
            aria-label="Search your photos"
          />
          {!query && <kbd>⌘ K</kbd>}
          {query && <button className="search-clear" onMouseDown={(event) => event.preventDefault()} onClick={() => { setQuery(""); searchInput.current?.focus(); }} aria-label="Clear search"><X size={17} /></button>}
          {searchOpen && !query && (
            <div className="search-suggestions">
              <p>Try searching for</p>
              <button onMouseDown={(event) => event.preventDefault()} onClick={() => setQuery("mountains")}><Search size={16} /> Mountains</button>
              <button onMouseDown={(event) => event.preventDefault()} onClick={() => setQuery("Maya")}><Search size={16} /> Maya</button>
              <button onMouseDown={(event) => event.preventDefault()} onClick={() => setQuery("October 2025")}><Search size={16} /> October 2025</button>
            </div>
          )}
        </div>
        <div className="header-actions">
          <button className="icon-button help-button" aria-label="Help" onClick={() => setNotice("Your photos are saved in this browser session")}><CircleHelp size={20} /></button>
          <button className="icon-button settings-button" aria-label="Settings" onClick={() => navigate("backup")}><Settings size={19} /></button>
          <button className="icon-button theme-toggle" aria-label={afterDark ? "Switch to light theme" : "Switch to after-dark theme"} title={afterDark ? "Switch to light theme" : "Switch to after-dark theme"} onClick={() => setAfterDark((current) => !current)}>{afterDark ? <Sun size={19} /> : <Moon size={19} />}</button>
          <button className="upload-button" onClick={() => setUploadMenu(!uploadMenu)}><Plus size={19} /><span>Create</span><ChevronDown size={15} /></button>
          {uploadMenu && <div className="create-menu"><button onClick={() => { setCreatingAlbum(true); setUploadMenu(false); }}><Image size={17} /> Create album</button><button onClick={() => { fileInput.current?.click(); setUploadMenu(false); }}><Upload size={17} /> Upload photos</button><button onClick={() => { setFullScreenUpload(true); setUploadMenu(false); }}><LayoutGrid size={17} /> Full-screen uploader</button></div>}
          <button className="avatar" aria-label="Account">A</button>
        </div>
        <input ref={fileInput} className="hidden-input" type="file" accept="image/*,video/*" multiple onChange={(event) => uploadFiles(event.target.files)} />
      </header>

      <div className="layout">
        <aside className={`sidebar ${sideOpen ? "sidebar-open" : ""}`}>
          <button className="new-album-button" onClick={() => setCreatingAlbum(true)}><Plus size={20} /> <span>Create</span></button>
          <nav className="primary-nav" aria-label="Main navigation">
            {navItems.map(({ id, label, icon: Icon }) => (
              <button key={id} className={`nav-item ${view === id ? "active" : ""}`} onClick={() => navigate(id)}><Icon size={20} /><span>{label}</span>{id === "sharing" && <span className="nav-count">2</span>}</button>
            ))}
          </nav>
          <div className="sidebar-divider" />
          <p className="nav-caption">COLLECTIONS</p>
          <nav className="collection-nav" aria-label="Collections">
            <button className={`nav-item ${view === "favorites" || (view === "album" && activeAlbum?.id === "favorites") ? "active" : ""}`} onClick={() => navigate("favorites")}><Heart size={19} /><span>Favorites</span></button>
            <button className={`nav-item ${view === "people" ? "active" : ""}`} onClick={() => navigate("people")}><Users size={19} /><span>People & pets</span></button>
            <button className={`nav-item ${view === "places" ? "active" : ""}`} onClick={() => navigate("places")}><MapPin size={19} /><span>Places</span></button>
            <button className={`nav-item ${view === "archive" ? "active" : ""}`} onClick={() => navigate("archive")}><Archive size={19} /><span>Archive</span></button>
            <button className={`nav-item ${view === "utilities" ? "active" : ""}`} onClick={() => navigate("utilities")}><SlidersHorizontal size={19} /><span>Utilities</span></button>
            <button className={`nav-item ${view === "trash" ? "active" : ""}`} onClick={() => navigate("trash")}><Trash2 size={19} /><span>Trash</span></button>
          </nav>
          <div className="sidebar-divider albums-divider" />
          <div className="albums-heading"><p className="nav-caption">ALBUMS</p><button className="tiny-add" aria-label="Create album" onClick={() => setCreatingAlbum(true)}><Plus size={17} /></button></div>
          <nav className="album-nav" aria-label="Albums">
            {albums.map((album) => (
              <button key={album.id} className={`album-link ${view === "album" && activeAlbum?.id === album.id ? "album-active" : ""}`} onClick={() => openAlbum(album)}>
                <span className="album-thumb" style={{ backgroundImage: `url("${album.cover}")` }} />
                <span className="album-link-label">{album.title}</span>
                {!album.smart && <span className="album-total">{collectionCount(album.id)}</span>}
              </button>
            ))}
          </nav>
          <div className="sidebar-bottom">
            <button className="storage-card" onClick={() => navigate("backup")}>
              <div className="storage-icon"><Cloud size={18} /></div>
              <div className="storage-copy"><strong>{backupSettings.enabled ? "Backup settings" : "Back up your photos"}</strong><span>{driveConnected ? "Google Drive · connected" : "Connect Google Drive"}</span></div>
              <ChevronRight size={17} />
            </button>
            <p className="storage-usage">{backupSettings.enabled ? `${backupEligibleCount} local items ready` : "Back up to Google Drive"}</p>
          </div>
        </aside>
        {sideOpen && <button className="sidebar-scrim" aria-label="Close menu" onClick={() => setSideOpen(false)} />}

        <main className="main-content">
          <div className="page-heading">
            <div>
              <div className="eyebrow">{view === "photos" ? "YOUR LIBRARY" : view === "album" ? "COLLECTION" : "YOUR LIBRARY"}</div>
              <h1>{heading()}</h1>
              {view === "photos" && <p className="page-subtitle">A little bit of everywhere, all in one place.</p>}
              {view === "archive" && <p className="page-subtitle">Photos you’ve hidden from your main library.</p>}
              {view === "trash" && <p className="page-subtitle">Items in trash are deleted after 60 days.</p>}
              {view === "favorites" && <p className="page-subtitle">The moments you want to keep close.</p>}
              {view === "album" && <p className="page-subtitle">{visiblePhotos.length} {visiblePhotos.length === 1 ? "photo" : "photos"}</p>}
              {view === "search" && <p className="page-subtitle">{visiblePhotos.length} results for “{query}”</p>}
            </div>
            <div className="heading-actions">
              {isGallery && <div className="sort-control">
                <button className={`sort-button ${sortMode === "auto" ? "sort-active" : ""}`} aria-label={`Sort photos, ${sortLabels[sortMode]}`} aria-expanded={sortMenuOpen} onClick={() => setSortMenuOpen(!sortMenuOpen)}><SlidersHorizontal size={17} /><span>Sort</span><span className="sort-current">{sortLabels[sortMode]}</span><ChevronDown size={14} /></button>
                {sortMenuOpen && <div className="sort-menu" role="menu">
                  <p>PHOTO ORDER</p>
                  {[
                    ["auto", "Auto sort by date"],
                    ["oldest", "Oldest first"],
                    ["name", "Name"],
                    ["place", "Location"],
                  ].map(([mode, label]) => <button key={mode} role="menuitemradio" aria-checked={sortMode === mode} className={sortMode === mode ? "sort-option selected" : "sort-option"} onClick={() => { setSortMode(mode); setSortMenuOpen(false); }}><span>{label}</span>{sortMode === mode && <Check size={16} />}</button>)}
                </div>}
              </div>}
              {isGallery && <button className={`round-action ${filter !== "all" ? "round-action-on" : ""}`} title="Filter photos" onClick={() => setFilter(filter === "all" ? "favorites" : filter === "favorites" ? "videos" : "all")}><ListFilter size={19} /></button>}
              {view === "photos" && <button className="view-toggle" title="Change view" onClick={() => setNotice("You’re viewing photos in grid view")}><LayoutGrid size={18} /><ChevronDown size={14} /></button>}
              {view === "album" && <button className="outline-button" onClick={() => setPhotoPickerOpen(true)}><Plus size={17} /> Add photos</button>}
              {view === "album" && activeAlbum && !activeAlbum.smart && <div className="album-actions-control">
                <button className="round-action" aria-label="Album options" aria-expanded={albumActionsOpen} onClick={() => setAlbumActionsOpen(!albumActionsOpen)}><Ellipsis size={19} /></button>
                {albumActionsOpen && <div className="album-actions-menu">
                  <button onClick={() => { setAlbumName(activeAlbum.title); setEditingAlbumId(activeAlbum.id); setAlbumActionsOpen(false); }}><Image size={16} /> Rename album</button>
                  <button className="danger-option" onClick={() => { setDeleteAlbumId(activeAlbum.id); setAlbumActionsOpen(false); }}><Trash2 size={16} /> Delete album</button>
                </div>}
              </div>}
            </div>
          </div>

          {selected.length > 0 && (
            <div className="selection-bar">
              <button className="icon-button selection-back" onClick={() => setSelected([])} aria-label="Clear selection"><X size={19} /></button>
              <strong>{selected.length} selected</strong>
              <span className="selection-spacer" />
              {view === "trash" ? <>
                <button title="Restore" onClick={restoreSelected}><RotateCcw size={18} /><span>Restore</span></button>
                <button title="Delete forever" onClick={deleteSelectedForever}><Trash2 size={18} /><span>Delete forever</span></button>
              </> : <>
                {view === "album" && activeAlbum && !activeAlbum.smart
                  ? <button title="Remove from album" onClick={removeSelectedFromAlbum}><X size={18} /><span>Remove from album</span></button>
                  : <button title="Add to album" onClick={() => setAlbumPickerOpen(true)}><Image size={18} /><span>Add to album</span></button>}
                <button title="Archive" onClick={archiveSelected}><Archive size={18} /><span>Archive</span></button>
                <button title="Delete" onClick={removeSelected}><Trash2 size={18} /><span>Delete</span></button>
                <button title="Share" onClick={() => setNotice("Share link copied")}><Share2 size={18} /><span>Share</span></button>
              </>}
            </div>
          )}

          {view === "photos" && !query && (
            <section className="memory-strip">
              <div className="memory-card memory-feature" style={{ backgroundImage: `linear-gradient(180deg, transparent 38%, rgba(15,20,19,.66)), url("${image("photo-1470770841072-f978cf4d019e", 1100)}")` }}>
                <span className="memory-label"><Sparkles size={14} /> A year ago</span>
                <strong>That October in Slovenia</strong>
                <span className="memory-date">October 18, 2024 · 12 photos</span>
                <button aria-label="Open memory" onClick={() => navigate("memories")} />
              </div>
              <div className="memory-card memory-secondary" style={{ backgroundImage: `linear-gradient(180deg, transparent 38%, rgba(15,20,19,.62)), url("${image("photo-1507525428034-b723cf961d3e", 900)}")` }}>
                <span className="memory-label"><Sparkles size={14} /> Your best of summer</span>
                <strong>Slow days by the sea</strong>
                <span className="memory-date">August 2025 · 8 photos</span>
                <button aria-label="Open summer memory" onClick={() => navigate("memories")} />
              </div>
              <button className="memory-next" aria-label="More memories" onClick={() => navigate("memories")}><ChevronRight size={20} /></button>
            </section>
          )}

          {view === "memories" && (
            <section className="feature-page">
              <div className="feature-intro"><span className="feature-icon"><Sparkles size={22} /></span><div><h2>Little trips down memory lane</h2><p>Rediscover favorite moments from your photo library.</p></div></div>
              <div className="memory-grid">
                {[["That October in Slovenia", "October 18, 2024 · 12 photos", starterPhotos[0].src], ["Slow days by the sea", "August 2025 · 8 photos", starterPhotos[4].src], ["A year of little adventures", "2024 · 36 photos", starterPhotos[7].src], ["Golden hour, lately", "From your recent photos", starterPhotos[2].src]].map(([title, date, src]) => <button className="memory-tile" key={title} style={{ backgroundImage: `linear-gradient(0deg, rgba(15,20,19,.7), transparent 70%), url("${src}")` }} onClick={() => setNotice(`Memory: ${title}`)}><span><Sparkles size={14} /> MEMORY</span><strong>{title}</strong><small>{date}</small></button>)}
              </div>
            </section>
          )}

          {view === "sharing" && (
            <section className="feature-page">
              <div className="feature-intro"><span className="feature-icon"><Users size={22} /></span><div><h2>Keep the good stuff together</h2><p>Share albums and see what friends are sharing with you.</p></div></div>
              <div className="sharing-card"><div className="sharing-cover" style={{ backgroundImage: `url("${starterPhotos[4].src}")` }} /><div className="sharing-copy"><span className="shared-pill">SHARED ALBUM</span><h3>Coast weekend 🌊</h3><p>Shared by Maya · 12 photos</p><div className="face-stack"><span>M</span><span>L</span><span>A</span><small>+2</small></div></div><button className="outline-button" onClick={() => openAlbum(albums.find((a) => a.id === "coast"))}>Open album</button></div>
              <div className="sharing-card"><div className="sharing-cover sharing-avatar"><Users size={24} /></div><div className="sharing-copy"><span className="shared-pill">PARTNER SHARING</span><h3>Sharing with Maya</h3><p>Photos of you, from May 2024</p></div><button className="outline-button" onClick={() => setNotice("Sharing settings opened")}>Manage</button></div>
              <button className="primary-cta" onClick={() => { setCreatingAlbum(true); setNotice("Create an album, then invite someone to share it"); }}><Plus size={18} /> Start a shared album</button>
            </section>
          )}

          {view === "people" && (
            <section className="feature-page people-page">
              <div className="feature-intro"><span className="feature-icon"><Users size={22} /></span><div><h2>Find photos by who’s in them</h2><p>Face analysis runs on this device. Photos and face descriptors stay in this browser.</p></div></div>
              <div className="people-toolbar">
                <span>{photosToScan.length ? `${photosToScan.length} uploaded ${photosToScan.length === 1 ? "photo" : "photos"} ready to scan` : "Only uploaded photos are analyzed; sample photos are never sent for processing."}</span>
                <div>
                  {peopleGroups.length > 0 && <label className="people-sort">Sort people
                    <select value={peopleSort} onChange={(event) => setPeopleSort(event.target.value)}>
                      <option value="count">Most photos</option>
                      <option value="name">Name</option>
                      <option value="recent">Recently added</option>
                    </select>
                  </label>}
                  <button className="primary-cta" onClick={scanForFaces} disabled={faceScan.running || photosToScan.length === 0}>
                    <Sparkles size={17} /> {faceScan.running ? "Scanning…" : "Scan for faces"}
                  </button>
                </div>
              </div>
              {faceScan.running && <div className="face-scan-progress" aria-live="polite">
                <span>{faceScan.completed === 0 ? "Loading local face models…" : `Scanning photo ${faceScan.completed} of ${faceScan.total}`}</span>
                <progress value={faceScan.completed} max={faceScan.total} />
              </div>}
              {peopleGroups.length > 0 ? <>
                {selectedPersonIds.length > 0 && <div className="people-selection-bar" role="status">
                  <span>{selectedPersonIds.length} selected</span>
                  <small>The first selected group’s name will be kept.</small>
                  <button className="primary-cta" onClick={mergeSelectedPeople} disabled={selectedPersonIds.length < 2}>
                    Merge groups
                  </button>
                  <button className="text-button" onClick={() => setSelectedPersonIds([])}>Cancel</button>
                </div>}
                <div className="people-grid">
                  {peopleGroups.map((person) => <article className="person-card" key={person.id}>
                    <label className="person-select">
                      <input
                        type="checkbox"
                        checked={selectedPersonIds.includes(person.id)}
                        onChange={() => togglePersonSelection(person.id)}
                        aria-label={`Select ${person.name} for merging`}
                      />
                      Select to merge
                    </label>
                    <button className="person-open" onClick={() => { setActivePersonId(person.id); navigate("person"); }}>
                      <img src={person.avatarSrc} alt="" style={{ objectPosition: person.avatarPosition }} />
                      <strong>{person.name}</strong>
                      <span>{person.photoCount} {person.photoCount === 1 ? "photo" : "photos"}</span>
                    </button>
                    {editingPersonId === person.id
                      ? <div className="person-name-editor">
                        <input aria-label="Person name" maxLength={40} value={personNameDraft} onChange={(event) => setPersonNameDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") savePersonName(person.id); if (event.key === "Escape") setEditingPersonId(null); }} />
                        <button onClick={() => savePersonName(person.id)}>Save</button>
                        <button onClick={() => setEditingPersonId(null)}>Cancel</button>
                      </div>
                      : <button className="person-rename" onClick={() => renamePerson(person.id)}>Rename</button>}
                  </article>)}
                </div>
              </> : <div className="empty-state people-empty">
                <span className="empty-icon"><Users size={28} /></span>
                <h2>{photosToScan.length ? "No people groups yet" : "No face groups yet"}</h2>
                <p>{photosToScan.length
                  ? "Scan uploaded photos with visible faces to create private groups."
                  : "Upload photos with visible faces, then scan them to build groups on this device."}</p>
              </div>}
              {hasFaceData && <div className="face-data-actions"><button className="text-button" onClick={clearFaceData}>Clear face data</button></div>}
            </section>
          )}

          {view === "places" && (
            <section className="feature-page"><div className="feature-intro"><span className="feature-icon"><MapPin size={22} /></span><div><h2>Your world, in photos</h2><p>Explore the places your photos take you.</p></div></div><div className="places-card"><div className="map-illustration"><span className="map-road road-one" /><span className="map-road road-two" /><span className="map-road road-three" /><span className="map-pin pin-one"><MapPin size={21} fill="currentColor" /></span><span className="map-pin pin-two"><MapPin size={21} fill="currentColor" /></span><span className="map-pin pin-three"><MapPin size={21} fill="currentColor" /></span><span className="map-water">PACIFIC OCEAN</span></div><div className="place-list">{[["Big Sur, California", "3 photos", starterPhotos[4].src], ["Portland, Oregon", "3 photos", starterPhotos[6].src], ["Lake Bled, Slovenia", "3 photos", starterPhotos[0].src]].map(([name, count, src]) => <button key={name} onClick={() => { setQuery(name.split(",")[0]); setView("search"); }}><img src={src} alt="" /><span><strong>{name}</strong><small>{count}</small></span><ChevronRight size={18} /></button>)}</div></div></section>
          )}

          {view === "utilities" && (
            <section className="feature-page"><div className="feature-intro"><span className="feature-icon"><SlidersHorizontal size={22} /></span><div><h2>Make your library your own</h2><p>Helpful tools for organizing and managing your photos.</p></div></div><div className="utility-grid">{[[Sparkles, "Create", "Make a collage, animation, or movie"], [Archive, "Archive", "Hide photos from your main view"], [Trash2, "Recently deleted", "Restore items you recently deleted"], [Cloud, "Free up space", "Remove backed-up items from your device"]].map(([Icon, title, copy]) => <button className="utility-card" key={title} onClick={() => title === "Archive" ? navigate("archive") : title === "Recently deleted" ? navigate("trash") : setNotice(`${title} is ready to use`)}><span><Icon size={21} /></span><strong>{title}</strong><p>{copy}</p><ChevronRight size={17} /></button>)}</div></section>
          )}

          {view === "backup" && (
            <section className="feature-page backup-page">
              <div className="feature-intro"><span className="feature-icon"><Cloud size={22} /></span><div><h2>Back up & sync your library</h2><p>Sync your private photo library between devices with Supabase, or use Google Drive backup.</p></div></div>
              <div className={supabaseSession ? "backup-connected-notice" : "backup-demo-notice"}>
                {supabaseSession ? <Check size={19} /> : <Info size={19} />}
                <div>
                  <strong>{!isSupabaseConfigured ? "Supabase setup required" : supabaseSession ? "Supabase account connected" : "Sign in to sync with Supabase"}</strong>
                  <p>{!isSupabaseConfigured
                    ? "Add the Supabase project URL and publishable key as VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in your Vercel project settings, then redeploy."
                    : supabaseSession
                      ? `Signed in as ${supabaseSession.user.email || "your Supabase account"}. Media is stored privately in your account.`
                      : "Create an account or sign in to sync uploaded photos, videos, and albums across your devices."}</p>
                </div>
                <span>{supabaseSession ? "CONNECTED" : isSupabaseConfigured ? "ACCOUNT" : "SETUP"}</span>
              </div>
              {isSupabaseConfigured && <div className="drive-setup-card supabase-auth-card">
                {supabaseSession ? <>
                  <div className="supabase-account-row">
                    <div><strong>{supabaseSession.user.email || "Supabase account"}</strong><small>Cloud media and library metadata are private to this signed-in account.</small></div>
                    <button className="outline-button" disabled={supabaseAuthBusy || supabaseSyncRunning} onClick={signOutSupabase}>Sign out</button>
                  </div>
                </> : <form onSubmit={(event) => { event.preventDefault(); submitSupabaseAuth(supabaseAuthMode); }}>
                  <div className="supabase-auth-tabs">
                    <button type="button" className={supabaseAuthMode === "signin" ? "supabase-auth-active" : ""} onClick={() => setSupabaseAuthMode("signin")}>Sign in</button>
                    <button type="button" className={supabaseAuthMode === "signup" ? "supabase-auth-active" : ""} onClick={() => setSupabaseAuthMode("signup")}>Create account</button>
                  </div>
                  <label htmlFor="supabase-email">Email</label>
                  <input id="supabase-email" type="email" autoComplete="email" required value={supabaseEmail} onChange={(event) => setSupabaseEmail(event.target.value)} />
                  <label htmlFor="supabase-password">Password</label>
                  <input id="supabase-password" type="password" autoComplete={supabaseAuthMode === "signup" ? "new-password" : "current-password"} minLength={8} required value={supabasePassword} onChange={(event) => setSupabasePassword(event.target.value)} />
                  <div className="drive-connect-actions">
                    <button className="primary-cta" type="submit" disabled={!supabaseAuthReady || supabaseAuthBusy}>
                      {supabaseAuthBusy ? "Working…" : supabaseAuthMode === "signup" ? "Create account" : "Sign in"}
                    </button>
                    <span>Password is sent directly to Supabase Auth, never stored in the photo library.</span>
                  </div>
                </form>}
              </div>}
              {supabaseSession && <div className="backup-action-row supabase-sync-row">
                <div><strong>{supabaseSyncRunning ? `Syncing ${supabaseSyncProgress.completed} of ${supabaseSyncProgress.total}` : supabaseLastSyncAt ? "Last Supabase sync" : "Supabase sync ready"}</strong><small>{supabaseLastSyncAt ? new Date(supabaseLastSyncAt).toLocaleString() : "Sync uploaded media and library changes across devices."}</small></div>
                <div className="backup-action-buttons">
                  <button className="primary-cta" disabled={supabaseSyncRunning || !storageReady} onClick={syncSupabaseLibrary}><Cloud size={17} />{supabaseSyncRunning ? "Syncing…" : "Sync with Supabase"}</button>
                </div>
                {supabaseSyncRunning && <div className="backup-progress" role="progressbar" aria-valuenow={supabaseSyncProgress.completed} aria-valuemin={0} aria-valuemax={supabaseSyncProgress.total}><span style={{ width: `${supabaseSyncProgress.total ? (supabaseSyncProgress.completed / supabaseSyncProgress.total) * 100 : 0}%` }} /></div>}
              </div>}
              <div className={driveConnected ? "backup-connected-notice" : "backup-demo-notice"}>
                {driveConnected ? <Check size={19} /> : <Info size={19} />}
                <div><strong>{driveConnected ? "Google Drive connected" : "Google Drive needs app setup"}</strong><p>{driveConnected ? "Connected for this browser session. For your security, the Google access token is kept in memory and isn’t saved." : "Create a Google OAuth Web client ID, enable the Google Drive API, and add this site’s origin to the authorized JavaScript origins. Then enter the client ID below."}</p></div>
                <span>{driveConnected ? "CONNECTED" : "SETUP"}</span>
              </div>
              <div className="backup-provider-card">
                <span className="drive-mark" aria-hidden="true"><span /><span /><span /></span>
                <div><strong>Google Drive</strong><small>Media and a private library sync file go to “Photos Library Backup”.</small></div>
                <span className={driveConnected ? "provider-status provider-connected" : "provider-status"}>{driveConnected ? "Connected this session" : "Not connected"}</span>
              </div>
              <div className="drive-setup-card">
                <label htmlFor="drive-client-id">Google OAuth client ID</label>
                <input id="drive-client-id" value={driveClientId} onChange={(event) => setDriveClientId(event.target.value)} placeholder="000000000000-abc123.apps.googleusercontent.com" autoComplete="off" spellCheck="false" />
                <small>Client IDs are public identifiers, not passwords. Only use a Web application client you created in your Google Cloud project.</small>
                <div className="drive-setup-help"><strong>Setup checklist</strong><ol><li>Deploy this project to Vercel and open its HTTPS site.</li><li>Enable the Google Drive API in Google Cloud Console.</li><li>Create an OAuth client ID for a Web application.</li><li>Add <code>{window.location.origin}</code> as an authorized JavaScript origin.</li><li>If the consent screen is in testing, add your Google account as a test user.</li></ol><a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer">Open Google Cloud credentials <ChevronRight size={14} /></a></div>
                <div className="drive-connect-actions">
                  <button className="primary-cta" disabled={!driveClientId.trim() || backupRunning} onClick={driveConnected ? disconnectGoogleDrive : connectGoogleDrive}><Cloud size={17} />{driveConnected ? "Disconnect Google Drive" : "Connect Google Drive"}</button>
                  {driveConnected && <span>Only files created by this app are in scope.</span>}
                </div>
              </div>
              <div className="backup-options-card">
                <div className="backup-option-row">
                  <div><strong>Back up to Google Drive</strong><small>Allow uploads to your connected Drive.</small></div>
                  <label className="switch-control"><input type="checkbox" checked={backupSettings.enabled} onChange={(event) => setBackupSettings((current) => ({ ...current, enabled: event.target.checked }))} /><span /></label>
                </div>
                <div className="backup-option-row">
                  <div><strong>Automatically back up new uploads</strong><small>Uploads pending items while this app is open and Google Drive is connected.</small></div>
                  <label className="switch-control"><input type="checkbox" aria-label="Automatically back up new uploads" checked={Boolean(backupSettings.autoBackup)} onChange={(event) => setBackupSettings((current) => ({ ...current, autoBackup: event.target.checked }))} /><span /></label>
                </div>
                <div className="backup-option-row">
                  <div><strong>Include videos</strong><small>{backupEligibleCount} items currently included.</small></div>
                  <label className="switch-control"><input type="checkbox" checked={backupSettings.includeVideos} onChange={(event) => setBackupSettings((current) => ({ ...current, includeVideos: event.target.checked }))} /><span /></label>
                </div>
                <div className="backup-option-row">
                  <div><strong>Back up over Wi-Fi only</strong><small>Mobile-data networks are skipped when the browser identifies them.</small></div>
                  <label className="switch-control"><input type="checkbox" checked={backupSettings.wifiOnly} onChange={(event) => setBackupSettings((current) => ({ ...current, wifiOnly: event.target.checked }))} /><span /></label>
                </div>
                <div className="backup-option-row backup-quality-row">
                  <div><strong>Upload size</strong><small>Choose the quality for a future backup.</small></div>
                  <select value={backupSettings.quality} onChange={(event) => setBackupSettings((current) => ({ ...current, quality: event.target.value }))} aria-label="Backup upload size">
                    <option value="original">Original quality</option>
                    <option value="storage-saver">Storage saver</option>
                  </select>
                </div>
              </div>
              <div className="backup-action-row">
                <div><strong>{backupRunning ? `Syncing ${backupProgress.completed} of ${backupProgress.total}` : backupSettings.lastSyncAt ? "Last synced" : "Not synced yet"}</strong><small>{backupSettings.lastSyncAt ? new Date(backupSettings.lastSyncAt).toLocaleString() : `${backupPendingCount} local items ready to upload`}</small></div>
                <div className="backup-action-buttons">
                  <button className="outline-button" disabled={!driveConnected || backupRunning} onClick={syncDriveLibrary}><Cloud size={16} />{backupRunning ? "Syncing…" : "Sync now"}</button>
                  <button className="primary-cta" disabled={!driveConnected || !backupSettings.enabled || backupRunning || backupEligibleCount === 0} onClick={backupToGoogleDrive}><Cloud size={17} />{backupRunning ? "Working…" : "Back up now"}</button>
                </div>
              </div>
              {backupRunning && <div className="backup-progress" role="progressbar" aria-valuenow={backupProgress.completed} aria-valuemin={0} aria-valuemax={backupProgress.total}><span style={{ width: `${backupProgress.total ? (backupProgress.completed / backupProgress.total) * 100 : 0}%` }} /></div>}
              <p className="backup-footnote">Sync uploads and downloads app-uploaded media plus photo details, favorites, albums, archive and trash state. Sample photos are excluded. Face descriptors and person names remain on each device. Use Sync now on both devices after making changes; keep this app open until it finishes. OAuth must be configured for this deployed site’s origin. Permanent deletions and concurrent edits to the same item are not reconciled automatically. On Android, install from Chrome’s menu using “Add to Home screen” or “Install app”. Google Drive storage is shared with your account quota.</p>
            </section>
          )}

          {isGallery && (
            <section className="gallery-section">
              {view === "person" && <button className="text-button person-back-button" onClick={() => navigate("people")}>← Back to People & pets</button>}
              {view === "photos" && !query && <div className="timeline-intro"><h2>Recently added</h2><span>Every photo has a story.</span></div>}
              {filter !== "all" && <div className="active-filter"><span>{filter === "favorites" ? "Favorites" : "Videos"}</span><button onClick={() => setFilter("all")}><X size={14} /> Clear filter</button></div>}
              {groupedPhotos.length ? groupedPhotos.map(([date, group]) => (
                <div className="date-group" key={date}>
                  <div className="date-heading"><h3>{date}</h3><button className="date-select" onClick={() => {
                    const ids = group.map((p) => p.id);
                    setSelected((current) => ids.every((id) => current.includes(id)) ? current.filter((id) => !ids.includes(id)) : [...new Set([...current, ...ids])]);
                  }}>Select</button></div>
                  <div className="photo-grid">
                    {group.map((photo) => (
                      <article key={photo.id} className={`photo-card ${selected.includes(photo.id) ? "photo-selected" : ""}`} onClick={() => selected.length ? toggleSelected(photo.id) : view === "trash" ? null : openPhoto(photo)}>
                        {photo.type === "video"
                          ? <video src={photo.src} muted playsInline preload="metadata" aria-label={photo.title} />
                          : <img src={photo.src} alt={photo.title} loading="lazy" />}
                        {photo.type === "video" && <span className="video-badge">▶ VIDEO</span>}
                        <button className={`select-check ${selected.includes(photo.id) ? "checked" : ""}`} aria-label={selected.includes(photo.id) ? "Deselect photo" : "Select photo"} onClick={(event) => { event.stopPropagation(); toggleSelected(photo.id); }}>{selected.includes(photo.id) && <Check size={15} />}</button>
                        <button className="photo-more" aria-label="More options" onClick={(event) => { event.stopPropagation(); setMenuPhoto(menuPhoto === photo.id ? null : photo.id); }}><MoreHorizontal size={18} /></button>
                        {menuPhoto === photo.id && <div className="photo-menu" onClick={(event) => event.stopPropagation()}>
                          {view === "trash" ? <>
                            <button onClick={() => { restorePhoto(photo.id); setMenuPhoto(null); }}><RotateCcw size={16} /> Restore</button>
                            <button onClick={() => { setPhotos((current) => current.filter((p) => p.id !== photo.id)); setMenuPhoto(null); setNotice("Photo permanently deleted"); }}><Trash2 size={16} /> Delete forever</button>
                          </> : <>
                            {photo.fileBlob && <button onClick={() => { downloadPhoto(photo); setMenuPhoto(null); }}><Download size={16} /> {photo.edited ? "Download edited copy" : "Download original"}</button>}
                            <button onClick={() => { toggleFavorite(photo.id); setMenuPhoto(null); }}><Heart size={16} /> {photo.favorite ? "Remove from favorites" : "Add to favorites"}</button>
                            <button onClick={() => { setPhotoFlag(photo.id, "archived", !photo.archived); setMenuPhoto(null); setNotice(photo.archived ? "Photo moved to library" : "Photo archived"); }}><Archive size={16} /> {photo.archived ? "Move to library" : "Archive"}</button>
                            <button onClick={() => { setPhotoFlag(photo.id, "trashed"); setMenuPhoto(null); setNotice("Photo moved to trash"); }}><Trash2 size={16} /> Move to trash</button>
                          </>}
                        </div>}
                        {photo.favorite && <span className="favorite-mark"><Heart size={14} fill="currentColor" /></span>}
                        <div className="photo-caption"><strong>{photo.title}</strong><span>{photo.place}</span></div>
                      </article>
                    ))}
                  </div>
                </div>
              )) : <div className="empty-state"><span className="empty-icon">{view === "trash" ? <Trash2 size={28} /> : view === "archive" ? <Archive size={28} /> : <Image size={28} />}</span><h2>{query ? "No photos found" : view === "trash" ? "Trash is empty" : view === "archive" ? "Nothing archived yet" : "No photos here yet"}</h2><p>{query ? "Try a different name, place, or date." : "Photos you add will show up here."}</p>{query && <button className="text-button" onClick={() => setQuery("")}>Clear search</button>}</div>}
              {view === "trash" && visiblePhotos.length > 0 && <button className="text-button empty-trash" onClick={() => { setPhotos((current) => current.filter((p) => !p.trashed)); setNotice("Trash emptied"); }}>Empty trash</button>}
              {view === "photos" && <div className="end-of-library"><span /> You’re all caught up <span /></div>}
            </section>
          )}
        </main>
      </div>

      {currentPhoto && (
        <div className="viewer" role="dialog" aria-modal="true" aria-label="Photo viewer" onClick={() => { setActivePhoto(null); setEditorOpen(false); setSlideshowPlaying(false); }}>
          <div className="viewer-top">
            <button className="viewer-back" aria-label="Close photo" onClick={() => { setActivePhoto(null); setEditorOpen(false); setSlideshowPlaying(false); }}><ArrowLeft size={21} /></button>
            <div className="viewer-title"><strong>{currentPhoto.title}</strong><span>{currentPhoto.date} · {currentPhoto.place}</span></div>
            <div className="viewer-actions">
              {currentPhoto.type !== "video" && <button aria-label="Edit photo" onClick={(event) => { event.stopPropagation(); openEditor(); }}><SlidersHorizontal size={19} /></button>}
              {currentPhoto.fileBlob && <button aria-label={currentPhoto.edited ? "Download edited copy" : "Download original"} title={currentPhoto.edited ? "Download edited copy" : "Download original"} onClick={(event) => { event.stopPropagation(); downloadPhoto(currentPhoto); }}><Download size={19} /></button>}
              <button aria-label={slideshowPlaying ? "Pause slideshow" : "Start slideshow"} title={slideshowPlaying ? "Pause slideshow" : "Start slideshow"} disabled={editorOpen || visiblePhotos.length < 2} onClick={(event) => { event.stopPropagation(); setSlideshowPlaying((playing) => !playing); }}>{slideshowPlaying ? <Pause size={19} /> : <Play size={19} />}</button>
              <button aria-label="Add to favorites" onClick={(event) => { event.stopPropagation(); toggleFavorite(currentPhoto.id); }}><Heart size={20} fill={currentPhoto.favorite ? "currentColor" : "none"} /></button>
              <button aria-label="Share" onClick={(event) => { event.stopPropagation(); sharePhoto(currentPhoto); }}><Share2 size={20} /></button>
              <button aria-label="More information" onClick={(event) => { event.stopPropagation(); setShowInfo(!showInfo); }}><Info size={20} /></button>
              <button aria-label="More options" onClick={(event) => { event.stopPropagation(); setNotice("More photo options"); }}><Ellipsis size={22} /></button>
            </div>
          </div>
          {!editorOpen && <button className="viewer-arrow viewer-prev" aria-label="Previous photo" onClick={(event) => { event.stopPropagation(); stepPhoto(-1); }}><ChevronLeft size={26} /></button>}
          <div className={`viewer-stage ${zoomLevel > 1 && !editorOpen ? "viewer-stage-zoomed" : ""} ${editorOpen ? "editor-stage" : ""}`} onClick={(event) => event.stopPropagation()}>
            {currentPhoto.type === "video"
              ? <video
                className="viewer-image viewer-video"
                src={currentPhoto.src}
                controls
                playsInline
                preload="metadata"
                style={viewerImageSize
                  ? { width: `${viewerImageSize.width * viewerFitScale}px`, height: `${viewerImageSize.height * viewerFitScale}px` }
                  : undefined}
                onLoadedMetadata={(event) => {
                  const { videoWidth, videoHeight } = event.currentTarget;
                  if (videoWidth && videoHeight) setViewerImageSize({ width: videoWidth, height: videoHeight });
                }}
              />
              : <img
                className="viewer-image"
                src={currentPhoto.src}
                alt={currentPhoto.title}
                style={editorOpen
                  ? { filter: editFilter(editDraft), transform: `rotate(${editDraft.rotation}deg) scaleX(${editDraft.flip ? -1 : 1})` }
                  : viewerImageSize ? { width: `${viewerImageSize.width * viewerFitScale * zoomLevel}px`, height: `${viewerImageSize.height * viewerFitScale * zoomLevel}px` } : undefined}
                onLoad={(event) => setViewerImageSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
              />}
          </div>
          {!editorOpen && <button className="viewer-arrow viewer-next" aria-label="Next photo" onClick={(event) => { event.stopPropagation(); stepPhoto(1); }}><ChevronRight size={26} /></button>}
          {!editorOpen && <div className="viewer-bottom"><span>{visiblePhotos.findIndex((p) => p.id === currentPhoto.id) + 1} of {visiblePhotos.length}</span><div><button onClick={(event) => { event.stopPropagation(); setShowPeople(!showPeople); }}><Users size={16} /> {currentPhoto.people?.length ? currentPhoto.people.join(", ") : "Add people"}</button><button onClick={(event) => { event.stopPropagation(); sharePhoto(currentPhoto); }}><Link size={16} /> Share</button></div></div>}
          {!editorOpen && slideshowPlaying && <div className="slideshow-progress" aria-label="Slideshow is playing"><span key={currentPhoto.id} /></div>}
          {!editorOpen && currentPhoto.type !== "video" && <div className="viewer-zoom" onClick={(event) => event.stopPropagation()}>
            <button aria-label="Zoom out" disabled={zoomLevel <= 1} onClick={() => setZoomLevel((level) => Math.max(1, level - 0.5))}><ZoomOut size={18} /></button>
            <span>{Math.round(zoomLevel * 100)}%</span>
            <button aria-label="Zoom in" disabled={zoomLevel >= 4} onClick={() => setZoomLevel((level) => Math.min(4, level + 0.5))}><ZoomIn size={18} /></button>
            {zoomLevel !== 1 && <button aria-label="Reset zoom" onClick={() => setZoomLevel(1)}>Fit</button>}
          </div>}
          {editorOpen && <aside className="editor-panel" onClick={(event) => event.stopPropagation()}>
            <div className="editor-panel-heading"><div><strong>Edit photo</strong><span>Adjustments are applied to a saved copy.</span></div><button aria-label="Close editor" onClick={() => setEditorOpen(false)}><X size={19} /></button></div>
            <section className="editor-section"><h3>Looks</h3><div className="look-options">{LOOKS.map((look) => <button key={look.id} className={editDraft.look === look.id ? "look-option look-selected" : "look-option"} onClick={() => setEditDraft((draft) => ({ ...draft, look: look.id }))}><span style={{ backgroundImage: `url("${currentPhoto.src}")`, filter: look.filter || "none" }} /><small>{look.label}</small></button>)}</div></section>
            <section className="editor-section"><h3>Light & color</h3>
              {[["brightness", "Brightness"], ["contrast", "Contrast"], ["saturation", "Saturation"]].map(([key, label]) => <label className="editor-slider" key={key}><span>{label}<output>{editDraft[key]}%</output></span><input type="range" min="50" max="150" value={editDraft[key]} onChange={(event) => setEditDraft((draft) => ({ ...draft, [key]: Number(event.target.value) }))} /></label>)}
            </section>
            <section className="editor-section"><h3>Transform</h3><div className="transform-actions"><button onClick={() => setEditDraft((draft) => ({ ...draft, rotation: (draft.rotation + 270) % 360 }))}><RotateCcw size={17} /> Rotate left</button><button onClick={() => setEditDraft((draft) => ({ ...draft, rotation: (draft.rotation + 90) % 360 }))}><RotateCw size={17} /> Rotate right</button><button onClick={() => setEditDraft((draft) => ({ ...draft, flip: !draft.flip }))}><FlipHorizontal size={17} /> Flip</button></div></section>
            <button className="editor-reset" onClick={() => setEditDraft({ ...initialEdit })}>Reset all edits</button>
            <div className="editor-footer"><button className="editor-cancel" onClick={() => setEditorOpen(false)}>Cancel</button><button className="editor-save" disabled={savingEdit} onClick={saveEditedPhoto}>{savingEdit ? "Saving…" : "Save copy"}</button></div>
          </aside>}
          {showInfo && <aside className="info-panel" onClick={(event) => event.stopPropagation()}>
            <div className="info-heading"><strong>Photo details</strong><button onClick={() => { setShowInfo(false); setDetailsEditing(false); }} aria-label="Close details"><X size={18} /></button></div>
            {detailsEditing
              ? <form className="info-edit-form" onSubmit={savePhotoDetails}>
                <label>Title<input value={detailsDraft.title} maxLength={100} onChange={(event) => setDetailsDraft((draft) => ({ ...draft, title: event.target.value }))} required /></label>
                <label>Date taken<input type="date" value={detailsDraft.date} onChange={(event) => setDetailsDraft((draft) => ({ ...draft, date: event.target.value }))} required /></label>
                <label>Location<input value={detailsDraft.place} maxLength={120} onChange={(event) => setDetailsDraft((draft) => ({ ...draft, place: event.target.value }))} placeholder="Add a location" /></label>
                <div className="info-detail-actions"><button type="button" className="info-edit-cancel" onClick={() => setDetailsEditing(false)}>Cancel</button><button type="submit" className="info-edit-save" disabled={!detailsDraft.title.trim() || !detailsDraft.date}>Save</button></div>
              </form>
              : <>
                <h3>{currentPhoto.title}</h3>
                <p>{currentPhoto.date}</p>
                <p><MapPin size={15} /> {currentPhoto.place || "No location"}</p>
                <p><Image size={15} /> Added to your library</p>
                <button className="info-album-button" onClick={startEditingPhotoDetails}><Pencil size={16} /> Edit details</button>
                <button className="info-album-button" onClick={() => { setCreatingAlbum(true); setShowInfo(false); }}><Plus size={16} /> Add to album</button>
              </>}
          </aside>}
          {showPeople && <div className="people-popover" onClick={(event) => event.stopPropagation()}><strong>People in this photo</strong><p>{currentPhoto.people?.length ? currentPhoto.people.join(", ") : "No people tagged yet"}</p><button onClick={() => { setShowPeople(false); setNotice("People tagging is ready"); }}>Add a name</button></div>}
        </div>
      )}

      {(fullScreenUpload || dragActive) && (
        <div className={`upload-overlay ${dragActive ? "upload-overlay-dragging" : ""}`} onClick={() => { if (!dragActive) setFullScreenUpload(false); }}>
          <div className="upload-dropzone" onClick={(event) => event.stopPropagation()}>
            {fullScreenUpload && <button className="upload-close" aria-label="Close uploader" onClick={() => setFullScreenUpload(false)}><X size={21} /></button>}
            <span className="upload-illustration"><Upload size={31} /></span>
            <h2>{dragActive ? "Drop photos to upload" : "Add photos to your library"}</h2>
            <p>{dragActive ? "Your photos and videos will be added automatically." : "Drag and drop photos or videos anywhere here, or choose files from your device."}</p>
            {!dragActive && <button className="primary-cta" onClick={() => fileInput.current?.click()}><Upload size={17} /> Choose photos</button>}
            <span className="upload-supported">JPG, PNG, GIF, WEBP, MP4 and other common formats</span>
          </div>
        </div>
      )}

      {(creatingAlbum || editingAlbumId) && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) { setCreatingAlbum(false); setEditingAlbumId(null); setAlbumName(""); } }}>
          <form className="album-modal" onSubmit={editingAlbumId ? renameAlbum : createAlbum}>
            <div className="modal-top"><span className="modal-icon"><Image size={20} /></span><button type="button" className="icon-button" aria-label="Close" onClick={() => { setCreatingAlbum(false); setEditingAlbumId(null); setAlbumName(""); }}><X size={20} /></button></div>
            <h2>{editingAlbumId ? "Rename album" : "Create album"}</h2><p>{editingAlbumId ? "Choose a new name for this collection." : selected.length ? `${selected.length} selected photos will be added.` : "Give your memories a place of their own."}</p>
            <label htmlFor="album-name">Album name</label><input id="album-name" autoFocus maxLength={60} value={albumName} onChange={(event) => setAlbumName(event.target.value)} placeholder="e.g. Summer road trip" />
            <div className="modal-actions"><button type="button" className="cancel-button" onClick={() => { setCreatingAlbum(false); setEditingAlbumId(null); setAlbumName(""); }}>Cancel</button><button type="submit" className="primary-cta" disabled={!albumName.trim()}>{editingAlbumId ? "Save" : "Create"}</button></div>
          </form>
        </div>
      )}
      {albumPickerOpen && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setAlbumPickerOpen(false); }}>
          <section className="album-modal album-picker">
            <div className="modal-top"><span className="modal-icon"><Image size={20} /></span><button className="icon-button" aria-label="Close" onClick={() => setAlbumPickerOpen(false)}><X size={20} /></button></div>
            <h2>Add to album</h2><p>Choose an album for {selected.length} selected {selected.length === 1 ? "photo" : "photos"}.</p>
            <div className="album-picker-list">{albums.filter((album) => !album.smart).map((album) => <button key={album.id} onClick={() => addSelectedToAlbum(album)}><span className="album-picker-cover" style={{ backgroundImage: `url("${album.cover}")` }} /><span><strong>{album.title}</strong><small>{collectionCount(album.id)} photos</small></span><ChevronRight size={17} /></button>)}</div>
            {!albums.some((album) => !album.smart) && <p className="picker-empty">Create an album first to organize these photos.</p>}
            <div className="modal-actions"><button className="cancel-button" onClick={() => { setAlbumPickerOpen(false); setCreatingAlbum(true); }}>Create album</button></div>
          </section>
        </div>
      )}
      {photoPickerOpen && activeAlbum && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) { setPhotoPickerOpen(false); setPickerSelected([]); } }}>
          <section className="album-modal photo-picker">
            <div className="modal-top"><span className="modal-icon"><Image size={20} /></span><button className="icon-button" aria-label="Close" onClick={() => { setPhotoPickerOpen(false); setPickerSelected([]); }}><X size={20} /></button></div>
            <h2>Add photos</h2><p>Select items from your library to add to {activeAlbum.title}.</p>
            <div className="photo-picker-list">{photos.filter((photo) => !photo.trashed && !photo.archived && !(photo.albums || []).includes(activeAlbum.id)).map((photo) => <button key={photo.id} className={pickerSelected.includes(photo.id) ? "picker-photo picker-photo-selected" : "picker-photo"} onClick={() => setPickerSelected((current) => current.includes(photo.id) ? current.filter((id) => id !== photo.id) : [...current, photo.id])}>{photo.type === "video" ? <video src={photo.src} muted playsInline preload="metadata" /> : <img src={photo.src} alt="" />}<span className="picker-photo-check">{pickerSelected.includes(photo.id) && <Check size={14} />}</span></button>)}</div>
            {!photos.some((photo) => !photo.trashed && !photo.archived && !(photo.albums || []).includes(activeAlbum.id)) && <p className="picker-empty">All your library photos are already in this album.</p>}
            <div className="modal-actions"><button className="cancel-button" onClick={() => { setPhotoPickerOpen(false); setPickerSelected([]); }}>Cancel</button><button className="primary-cta" disabled={!pickerSelected.length} onClick={addPickedPhotosToAlbum}>Add {pickerSelected.length || ""} photos</button></div>
          </section>
        </div>
      )}
      {deleteAlbumId && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setDeleteAlbumId(null); }}>
          <section className="album-modal">
            <div className="modal-top"><span className="modal-icon"><Trash2 size={20} /></span><button className="icon-button" aria-label="Close" onClick={() => setDeleteAlbumId(null)}><X size={20} /></button></div>
            <h2>Delete album?</h2><p>“{albums.find((album) => album.id === deleteAlbumId)?.title}” will be deleted. Photos in the album will remain in your library.</p>
            <div className="modal-actions"><button className="cancel-button" onClick={() => setDeleteAlbumId(null)}>Cancel</button><button className="danger-button" onClick={deleteAlbum}>Delete album</button></div>
          </section>
        </div>
      )}
      {notice && <div className="toast"><Check size={17} />{notice}{undoAction && <button className="toast-undo" onClick={() => { undoAction(); setUndoAction(null); setNotice("Changes undone"); }} aria-label="Undo last action">Undo</button>}<button onClick={() => { setNotice(""); setUndoAction(null); }} aria-label="Dismiss"><X size={15} /></button></div>}
    </div>
  );
}

export default App;
