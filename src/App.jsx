import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Archive, ArrowLeft, Check, ChevronDown, ChevronLeft, ChevronRight, Download, Pencil,
  CircleHelp, Cloud, Ellipsis, Heart, Image, Info, LayoutGrid, Link,
  ListFilter, MapPin, Menu, MoreHorizontal, Plus, RotateCcw, Search,
  Settings, Share2, SlidersHorizontal, Sparkles, Trash2, Upload, Users, X,
  ZoomIn, ZoomOut, Moon, Sun, RotateCw, FlipHorizontal, Play, Pause, LogOut, Mail,
} from "lucide-react";
import {
  clearCachedLibrary, downloadPhotoMedia, loadLibrary, readCachedLibrary, saveLibrary, writeCachedLibrary,
} from "./storage.js";
import { isSupabaseConfigured, supabase } from "./supabase.js";

const image = (id, width = 900) => `https://images.unsplash.com/${id}?auto=format&fit=crop&w=${width}&q=85`;
let faceEnginePromise;
let tagEnginePromise;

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

function loadTagEngine() {
  if (!tagEnginePromise) {
    tagEnginePromise = import("@vladmandic/human").then(async ({ Human }) => {
      const human = new Human({
        backend: "webgl",
        debug: false,
        modelBasePath: "/models/",
        warmup: "none",
        face: { enabled: false },
        body: { enabled: false },
        hand: { enabled: false },
        object: { enabled: true, minConfidence: 0.35, maxDetected: 20 },
        segmentation: { enabled: false },
        gesture: { enabled: false },
      });
      await human.load();
      return human;
    }).catch((error) => {
      tagEnginePromise = null;
      throw error;
    });
  }
  return tagEnginePromise;
}

function photoSyncSignature(photo) {
  const {
    src, thumbnailSrc, fileBlob, faces, faceAnalyzedAt, syncUpdatedAt,
    driveFileId, mediaMissing, ...metadata
  } = photo;
  return JSON.stringify(metadata);
}

function albumSyncSignature(album) {
  const { syncUpdatedAt, cover, ...metadata } = album;
  return JSON.stringify(metadata);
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
].map((photo) => ({
  ...photo,
  thumbnailSrc: photo.src.replace("w=900&q=85", "w=480&q=68"),
}));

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
  const [authLoading, setAuthLoading] = useState(true);
  const [authUser, setAuthUser] = useState(null);
  const [authMode, setAuthMode] = useState("sign-in");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");
  const [authMessage, setAuthMessage] = useState("");
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [librarySaveError, setLibrarySaveError] = useState("");
  const [missingMediaCount, setMissingMediaCount] = useState(0);
  const [libraryLoadError, setLibraryLoadError] = useState("");
  const [libraryReloadKey, setLibraryReloadKey] = useState(0);
  const [loadedLibraryUserId, setLoadedLibraryUserId] = useState(null);
  const [personNames, setPersonNames] = useState({});
  const [view, setView] = useState("photos");
  const [activePersonId, setActivePersonId] = useState(null);
  const [peopleSort, setPeopleSort] = useState("count");
  const [selectedPersonIds, setSelectedPersonIds] = useState([]);
  const [editingPersonId, setEditingPersonId] = useState(null);
  const [personNameDraft, setPersonNameDraft] = useState("");
  const [faceScan, setFaceScan] = useState({ running: false, completed: 0, total: 0 });
  const [tagScan, setTagScan] = useState({ running: false, completed: 0, total: 0 });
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
  const [privacyLocked, setPrivacyLocked] = useState(false);
  const [sideOpen, setSideOpen] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [detailsEditing, setDetailsEditing] = useState(false);
  const [detailsDraft, setDetailsDraft] = useState({ title: "", date: "", place: "" });
  const [showPeople, setShowPeople] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editDraft, setEditDraft] = useState(initialEdit);
  const [savingEdit, setSavingEdit] = useState(false);
  const [storageReady, setStorageReady] = useState(false);
  const [savingLibrary, setSavingLibrary] = useState(false);
  const [librarySaveRetryKey, setLibrarySaveRetryKey] = useState(0);
  const [slideshowPlaying, setSlideshowPlaying] = useState(false);
  const [uploadMenu, setUploadMenu] = useState(false);
  const [afterDark, setAfterDark] = useState(() => localStorage.getItem("photos-theme") !== "light");
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [sortMode, setSortMode] = useState("auto");
  const [photoLayout, setPhotoLayout] = useState("masonry");
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [fullScreenUpload, setFullScreenUpload] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [zoomLevel, setZoomLevel] = useState(1);
  const [viewerImageSize, setViewerImageSize] = useState(null);
  const fileInput = useRef(null);
  const searchInput = useRef(null);
  const viewerPointersRef = useRef(new Map());
  const viewerGestureRef = useRef(null);
  const privacyTouchPointersRef = useRef(new Set());
  const dragDepth = useRef(0);
  const faceScanRunningRef = useRef(false);
  const tagScanRunningRef = useRef(false);
  const photoSyncSnapshotRef = useRef(new Map());
  const albumSyncSnapshotRef = useRef(new Map());
  const pendingUploadIdsRef = useRef(new Set());
  const saveQueueRef = useRef(Promise.resolve());
  const inFlightSavesRef = useRef(0);
  const displayedLibraryUserIdRef = useRef(null);
  const authUserRef = useRef(authUser);
  authUserRef.current = authUser;

  useEffect(() => {
    if (!authUser || authLoading || !/Android/i.test(navigator.userAgent)) return undefined;

    const lockWhenHidden = () => {
      if (document.visibilityState === "hidden") setPrivacyLocked(true);
    };
    const lockOnPageHide = () => setPrivacyLocked(true);
    document.addEventListener("visibilitychange", lockWhenHidden);
    window.addEventListener("pagehide", lockOnPageHide);
    return () => {
      document.removeEventListener("visibilitychange", lockWhenHidden);
      window.removeEventListener("pagehide", lockOnPageHide);
    };
  }, [authLoading, authUser]);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setAuthLoading(false);
      return undefined;
    }

    let active = true;
    const acceptSession = (session) => {
      const nextUser = session?.user || null;
      if (authUserRef.current?.id !== nextUser?.id) {
        setStorageReady(false);
        setLoadedLibraryUserId(null);
        setLibraryLoadError("");
      }
      setAuthUser(nextUser);
      setAuthLoading(false);
    };
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      acceptSession(session);
    });

    supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return;
      if (error) setAuthError(`Could not restore your sign-in: ${error.message}`);
      acceptSession(data.session);
    }).catch((error) => {
      if (!active) return;
      setAuthError(error instanceof Error ? error.message : "Could not restore your sign-in.");
      setAuthLoading(false);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!authUser) {
      setStorageReady(false);
      setLoadedLibraryUserId(null);
      setLibraryLoadError("");
      setLibrarySaveError("");
      setMissingMediaCount(0);
      displayedLibraryUserIdRef.current = null;
      setPhotos(starterPhotos);
      setAlbums(initialAlbums);
      setPersonNames({});
      return undefined;
    }

    let cancelled = false;
    setStorageReady(false);
    setLibraryLoadError("");
    setLibrarySaveError("");
    setMissingMediaCount(0);
    if (displayedLibraryUserIdRef.current !== authUser.id) {
      setPhotos([]);
      setAlbums([]);
      setPersonNames({});
    }
    let loadFailed = false;
    let networkLoaded = false;
    let cachedSnapshot = null;
    const applyLibrary = (savedLibrary) => {
      const restoredPhotos = savedLibrary?.photos || starterPhotos;
      const restoredAlbums = savedLibrary?.albums || initialAlbums;
      if (!savedLibrary) {
        photoSyncSnapshotRef.current = new Map();
        albumSyncSnapshotRef.current = new Map();
      }
      photoSyncSnapshotRef.current = new Map(restoredPhotos.map((photo) => [
        String(photo.id),
        { signature: photoSyncSignature(photo), syncUpdatedAt: photo.syncUpdatedAt },
      ]));
      albumSyncSnapshotRef.current = new Map(restoredAlbums.map((album) => [
        String(album.id),
        { signature: albumSyncSignature(album), syncUpdatedAt: album.syncUpdatedAt },
      ]));
      setPhotos(restoredPhotos);
      setAlbums(restoredAlbums);
      setPersonNames(savedLibrary?.personNames || {});
      const missingPhotos = restoredPhotos.filter((photo) => photo.mediaMissing);
      setMissingMediaCount(missingPhotos.length);
      if (missingPhotos.length) {
        setNotice(`${missingPhotos.length} original ${missingPhotos.length === 1 ? "item is" : "items are"} missing from cloud storage. Re-upload originals if available.`);
      }
      displayedLibraryUserIdRef.current = authUser.id;
      setLoadedLibraryUserId(authUser.id);
    };

    readCachedLibrary(authUser.id).then((cachedLibrary) => {
      if (!cancelled && !networkLoaded && cachedLibrary) {
        cachedSnapshot = cachedLibrary;
        applyLibrary(cachedLibrary.library);
      }
    }).catch((error) => {
      console.error("Could not read the local photo cache.", error);
    });

    loadLibrary(authUser.id).then((savedLibrary) => {
      networkLoaded = true;
      if (cancelled) return;
      const reuseCachedUrls = savedLibrary && cachedSnapshot
        && cachedSnapshot.expiresAt > Date.now() + 60 * 60 * 1000;
      const cachedPhotosById = reuseCachedUrls
        ? new Map(cachedSnapshot.library.photos.map((photo) => [String(photo.id), photo]))
        : new Map();
      const libraryToDisplay = reuseCachedUrls
        ? {
          ...savedLibrary,
          photos: savedLibrary.photos.map((photo) => {
            const cachedPhoto = cachedPhotosById.get(String(photo.id));
            const sameMedia = photo.storagePath
              ? cachedPhoto?.storagePath === photo.storagePath
                && cachedPhoto?.thumbnailPath === photo.thumbnailPath
              : cachedPhoto?.src === photo.src;
            return sameMedia
              ? { ...photo, src: cachedPhoto.src, thumbnailSrc: cachedPhoto.thumbnailSrc }
              : photo;
          }),
        }
        : savedLibrary;
      const libraryToCache = {
        photos: libraryToDisplay?.photos || starterPhotos,
        albums: libraryToDisplay?.albums || initialAlbums,
        personNames: libraryToDisplay?.personNames || {},
      };
      applyLibrary(libraryToDisplay);
      writeCachedLibrary(
        authUser.id,
        libraryToCache,
        reuseCachedUrls ? cachedSnapshot.expiresAt : undefined,
      ).catch((error) => {
        console.error("Could not update the local photo cache.", error);
      });
    }).catch((error) => {
      if (!cancelled) {
        loadFailed = true;
        setLibraryLoadError(error instanceof Error ? error.message : "Could not load your cloud library.");
      }
    }).finally(() => {
      if (!cancelled && !loadFailed) setStorageReady(true);
    });
    return () => { cancelled = true; };
  }, [authUser?.id, libraryReloadKey]);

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
    if (!storageReady || !authUser || loadedLibraryUserId !== authUser.id) return undefined;
    const userId = authUser.id;
    const hasPendingMedia = photos.some((photo) => (
      photo.fileBlob && (!photo.storagePath || photo.mediaDirty)
    ));
    const timer = window.setTimeout(() => {
      inFlightSavesRef.current += 1;
      setSavingLibrary(true);
      setLibrarySaveError("");
      const savePromise = saveQueueRef.current.then(() => (
        saveLibrary(photos, albums, personNames, userId)
      ));
      saveQueueRef.current = savePromise.catch(() => undefined);
      savePromise.then((savedPhotos) => {
        if (authUserRef.current?.id !== userId) return;
        setLibrarySaveError("");
        const byId = new Map(savedPhotos.map((photo) => [String(photo.id), photo]));
        setPhotos((current) => current.map((photo) => {
          const saved = byId.get(String(photo.id));
          return saved?.storagePath && (
            photo.storagePath !== saved.storagePath
            || photo.thumbnailPath !== saved.thumbnailPath
            || photo.mediaDirty
          )
            ? {
              ...photo,
              storagePath: saved.storagePath,
              thumbnailSrc: saved.thumbnailSrc || photo.thumbnailSrc,
              thumbnailPath: saved.thumbnailPath || photo.thumbnailPath,
              mediaDirty: false,
            }
            : photo;
        }));
        const completedUploads = savedPhotos.filter((photo) => (
          photo.storagePath && pendingUploadIdsRef.current.delete(String(photo.id))
        )).length;
        if (completedUploads) {
          setNotice(`${completedUploads} ${completedUploads === 1 ? "item" : "items"} saved to your cloud library`);
        }
      }).catch((error) => {
        const message = error instanceof Error ? error.message : "Could not save your photo library.";
        setLibrarySaveError(message);
        setNotice(message);
      }).finally(() => {
        inFlightSavesRef.current -= 1;
        if (inFlightSavesRef.current === 0) setSavingLibrary(false);
      });
    }, hasPendingMedia ? 0 : 350);
    return () => window.clearTimeout(timer);
  }, [photos, albums, personNames, storageReady, authUser?.id, loadedLibraryUserId, librarySaveRetryKey]);

  useEffect(() => {
    if (!savingLibrary) return undefined;
    const warnBeforeUnload = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [savingLibrary]);

  useEffect(() => {
    localStorage.setItem("photos-theme", afterDark ? "after-dark" : "light");
  }, [afterDark]);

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
      list = list.filter((p) => `${p.title} ${p.place} ${p.date} ${(p.people || []).join(" ")} ${(p.tags || []).join(" ")}`.toLowerCase().includes(q));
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
            avatarSrc: photo.thumbnailSrc || photo.src,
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

  const photosToScan = photos.filter((photo) => (
    !photo.trashed
    && photo.type !== "video"
    && (photo.fileBlob || photo.storagePath)
    && !photo.mediaMissing
    && !photo.faceAnalyzedAt
  ));
  const photosToTag = photos.filter((photo) => (
    !photo.trashed
    && photo.type !== "video"
    && (photo.fileBlob || photo.storagePath)
    && !photo.mediaMissing
    && !photo.tagsAnalyzedAt
  ));
  const hasFaceData = photos.some((photo) => photo.faceAnalyzedAt || (photo.faces || []).length > 0);

  const groupedPhotos = useMemo(() => {
    const groups = new Map();
    visiblePhotos.forEach((photo) => {
      if (!groups.has(photo.date)) groups.set(photo.date, []);
      groups.get(photo.date).push(photo);
    });
    return [...groups.entries()];
  }, [visiblePhotos]);
  const prioritizedPhotoIds = new Set(visiblePhotos.slice(0, 5).map((photo) => photo.id));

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
    viewerPointersRef.current.clear();
    viewerGestureRef.current = null;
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
    viewerPointersRef.current.clear();
    viewerGestureRef.current = null;
    setDetailsEditing(false);
    setActivePhoto(photo);
  }

  function handleViewerWheel(event) {
    if ((!event.ctrlKey && !event.metaKey) || editorOpen || currentPhoto?.type === "video") return;
    event.preventDefault();
    const delta = event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? event.deltaY * 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? event.deltaY * event.currentTarget.clientHeight
        : event.deltaY;
    setZoomLevel((level) => Math.min(4, Math.max(1, level * Math.exp(-delta * 0.01))));
  }

  function handleViewerPointerDown(event) {
    if (event.pointerType !== "touch" || editorOpen || currentPhoto?.type === "video") return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const pointers = viewerPointersRef.current;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (pointers.size >= 2) {
      const [first, second] = Array.from(pointers.values());
      viewerGestureRef.current = {
        mode: "pinch",
        startDistance: Math.hypot(second.x - first.x, second.y - first.y),
        startZoom: zoomLevel,
      };
    } else if (zoomLevel > 1) {
      viewerGestureRef.current = {
        mode: "pan",
        startX: event.clientX,
        startY: event.clientY,
        startScrollLeft: event.currentTarget.scrollLeft,
        startScrollTop: event.currentTarget.scrollTop,
      };
    } else {
      viewerGestureRef.current = null;
    }
  }

  function handleViewerPointerMove(event) {
    if (event.pointerType !== "touch") return;
    const pointers = viewerPointersRef.current;
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (pointers.size >= 2) {
      const [first, second] = Array.from(pointers.values());
      const gesture = viewerGestureRef.current;
      if (gesture?.mode !== "pinch" || !gesture.startDistance) return;
      const distance = Math.hypot(second.x - first.x, second.y - first.y);
      setZoomLevel(Math.min(4, Math.max(1, gesture.startZoom * distance / gesture.startDistance)));
      return;
    }

    const gesture = viewerGestureRef.current;
    if (gesture?.mode !== "pan") return;
    event.currentTarget.scrollLeft = gesture.startScrollLeft - (event.clientX - gesture.startX);
    event.currentTarget.scrollTop = gesture.startScrollTop - (event.clientY - gesture.startY);
  }

  function handleViewerPointerEnd(event) {
    if (event.pointerType !== "touch") return;
    const pointers = viewerPointersRef.current;
    pointers.delete(event.pointerId);

    if (pointers.size === 1 && zoomLevel > 1) {
      const [point] = pointers.values();
      viewerGestureRef.current = {
        mode: "pan",
        startX: point.x,
        startY: point.y,
        startScrollLeft: event.currentTarget.scrollLeft,
        startScrollTop: event.currentTarget.scrollTop,
      };
    } else if (pointers.size >= 2) {
      const [first, second] = Array.from(pointers.values());
      viewerGestureRef.current = {
        mode: "pinch",
        startDistance: Math.hypot(second.x - first.x, second.y - first.y),
        startZoom: zoomLevel,
      };
    } else {
      viewerGestureRef.current = null;
    }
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
          const bitmap = await createImageBitmap(await downloadPhotoMedia(photo));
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

  async function scanForTags(photoId = null) {
    if (tagScanRunningRef.current) return;
    const candidates = photos.filter((photo) => (
      !photo.trashed
      && photo.type !== "video"
      && (photo.fileBlob || photo.storagePath)
      && !photo.mediaMissing
      && (photoId !== null
        ? String(photo.id) === String(photoId)
        : !photo.tagsAnalyzedAt)
    ));
    if (!candidates.length) {
      setNotice(photoId ? "This photo is unavailable for tagging." : "There are no new photos to tag.");
      return;
    }

    tagScanRunningRef.current = true;
    setTagScan({ running: true, completed: 0, total: candidates.length });
    let taggedCount = 0;
    const failures = [];

    try {
      const human = await loadTagEngine();
      for (let index = 0; index < candidates.length; index += 1) {
        const photo = candidates[index];
        try {
          const bitmap = await createImageBitmap(await downloadPhotoMedia(photo));
          let detections;
          try {
            detections = (await human.detect(bitmap)).object || [];
          } finally {
            bitmap.close();
          }

          const tags = [...new Set(detections
            .filter((object) => object.score >= 0.35)
            .map((object) => object.label))].slice(0, 8);
          setPhotos((current) => current.map((item) => String(item.id) === String(photo.id)
            ? { ...item, tags, tagsAnalyzedAt: Date.now() }
            : item));
          taggedCount += 1;
        } catch (error) {
          failures.push(`${photo.title}: ${error instanceof Error ? error.message : "analysis failed"}`);
        }
        setTagScan((current) => ({ ...current, completed: index + 1 }));
      }

      setNotice(failures.length
        ? `${taggedCount} photos tagged; ${failures.length} could not be analyzed. ${failures[0]}`
        : `${taggedCount} ${taggedCount === 1 ? "photo" : "photos"} tagged on this device.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not load the local object recognition model.");
    } finally {
      tagScanRunningRef.current = false;
      setTagScan((current) => ({ ...current, running: false }));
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
    if (!window.confirm("Remove face groups and descriptors from your cloud library? Your photos will not be deleted.")) return;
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
    setNotice("Face data removed from your library.");
  }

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
        mediaDirty: true,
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

  async function downloadPhoto(photo) {
    try {
      const fileBlob = await downloadPhotoMedia(photo);
      const extension = fileBlob.type.split("/")[1]?.split(";")[0] || "bin";
      const baseName = photo.edited || !photo.fileName
        ? `${photo.title}.${extension}`
        : photo.fileName;
      const filename = baseName.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_");
      const url = URL.createObjectURL(fileBlob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice("Download started");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not download this photo.");
    }
  }

  function uploadFiles(files) {
    const chosen = Array.from(files || []);
    const supported = chosen.filter((file) => file.type.startsWith("image/") || file.type.startsWith("video/"));
    if (!supported.length) {
      if (chosen.length) setNotice("Choose image or video files to upload");
      return;
    }
    setLibrarySaveError("");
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
    added.forEach((photo) => pendingUploadIdsRef.current.add(String(photo.id)));
    setPhotos((current) => [...added, ...current]);
    setView("photos");
    setActiveAlbum(null);
    setFullScreenUpload(false);
    setUploadMenu(false);
    setNotice(`Saving ${added.length} ${added.length === 1 ? "item" : "items"} to your cloud library…`);
    if (fileInput.current) fileInput.current.value = "";
  }

  function retryLibrarySave() {
    if (savingLibrary || !librarySaveError) return;
    setLibrarySaveRetryKey((key) => key + 1);
    setNotice("Retrying save to your account…");
  }

  async function submitEmailAuth(event) {
    event.preventDefault();
    if (!supabase || authBusy) return;
    setAuthBusy(true);
    setAuthError("");
    setAuthMessage("");
    try {
      if (authMode === "sign-up") {
        const { data, error } = await supabase.auth.signUp({
          email: authEmail.trim(),
          password: authPassword,
          options: { emailRedirectTo: window.location.origin },
        });
        if (error) throw error;
        if (!data.session) {
          setAuthMessage("Check your email to confirm your account, then sign in.");
        }
      } else {
        const { error } = await supabase.auth.signInWithPassword({
          email: authEmail.trim(),
          password: authPassword,
        });
        if (error) throw error;
      }
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Could not authenticate your account.");
    } finally {
      setAuthBusy(false);
    }
  }

  async function signInWithGoogle() {
    if (!supabase || authBusy) return;
    setAuthBusy(true);
    setAuthError("");
    setAuthMessage("");
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: window.location.origin },
      });
      if (error) throw error;
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Could not sign in with Google.");
      setAuthBusy(false);
    }
  }

  async function signOutAccount() {
    if (!supabase) return;
    const { error } = await supabase.auth.signOut();
    if (error) {
      setNotice(`Could not sign out: ${error.message}`);
      return;
    }
    clearCachedLibrary(authUser.id).catch((cacheError) => {
      console.error("Could not clear the local photo cache after signing out.", cacheError);
    });
    navigator.serviceWorker?.controller?.postMessage({ type: "CLEAR_PRIVATE_MEDIA" });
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
      backup: "Account & storage",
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
  const viewerFitScale = viewerImageSize
    ? Math.min(1, (window.innerWidth - 180) / viewerImageSize.width, (window.innerHeight - 150) / viewerImageSize.height)
    : 1;
  const sortLabels = { auto: "Auto", oldest: "Oldest", name: "Name", place: "Location" };

  if (authLoading) {
    return <main className="auth-page theme-after-dark"><div className="auth-card" role="status">Checking your sign-in…</div></main>;
  }

  if (!authUser) {
    return (
      <main className="auth-page theme-after-dark">
        <div className="auth-shell">
          <section className="auth-showcase" aria-label="Photos, your private memory library">
            <div className="auth-brand"><span className="brand-mark"><span /><span /><span /><span /></span><span>Photos</span><span className="auth-brand-status"><span /> MEMORY SYSTEM ONLINE</span></div>
            <div className="auth-art" aria-hidden="true">
              <span className="auth-art-orbit auth-orbit-one" />
              <span className="auth-art-orbit auth-orbit-two" />
              <span className="auth-art-orbit auth-orbit-three" />
              <span className="auth-art-core"><Image size={34} strokeWidth={1.4} /></span>
              <span className="auth-art-spark auth-spark-one"><Sparkles size={16} /></span>
              <span className="auth-art-spark auth-spark-two"><Cloud size={17} /></span>
              <span className="auth-art-spark auth-spark-three"><Heart size={15} /></span>
            </div>
            <div className="auth-showcase-copy">
              <span className="auth-kicker"><span /> YOUR LIFE, IN HIGHER DEFINITION</span>
              <h2>Memories made<br />to outlast time.</h2>
              <p>A private, beautifully organized home for every photo, person, and place that matters.</p>
              <div className="auth-feature-row">
                <span><span className="auth-feature-dot" /> Yours alone</span>
                <span><span className="auth-feature-dot" /> Ready everywhere</span>
              </div>
            </div>
            <span className="auth-showcase-footer">PERSONAL ARCHIVE <span>·</span> EST. NOW</span>
          </section>
          <section className="auth-card">
            <div className="auth-card-topline"><span>PRIVATE MEMORY CLOUD</span><span>SECURE ACCESS <span className="auth-lock-dot" /></span></div>
            <h1>{authMode === "sign-up" ? "Create your account" : "Welcome back"}</h1>
            <p>{authMode === "sign-up" ? "Create a private space for the moments you want to keep." : "Your memories are right where you left them."}</p>
          {!isSupabaseConfigured && <div className="auth-setup-help">
            <strong>Sign-in setup is required</strong>
            <ol>
              <li>Copy <code>.env.example</code> to <code>.env.local</code> and set your Supabase URL and public anon key.</li>
              <li>Run the migration in <code>supabase/migrations</code>.</li>
              <li>Configure Google provider and redirect URLs in Supabase to enable Google sign-in.</li>
            </ol>
            <p>Never use a service-role key in this frontend.</p>
          </div>}
          <button className="auth-google-button" type="button" onClick={signInWithGoogle} disabled={authBusy || !isSupabaseConfigured}>
            <span className="google-g" aria-hidden="true">G</span>
            Continue with Google
          </button>
          <div className="auth-divider"><span>or continue with email</span></div>
          <form className="auth-form" onSubmit={submitEmailAuth}>
            <fieldset disabled={!isSupabaseConfigured || authBusy}>
            <label htmlFor="auth-email">Email</label>
            <div className="auth-input-wrap"><Mail size={17} /><input id="auth-email" type="email" autoComplete="email" required value={authEmail} onChange={(event) => setAuthEmail(event.target.value)} placeholder="you@example.com" /></div>
            <label htmlFor="auth-password">Password</label>
            <input id="auth-password" type="password" autoComplete={authMode === "sign-up" ? "new-password" : "current-password"} minLength={6} required value={authPassword} onChange={(event) => setAuthPassword(event.target.value)} placeholder="At least 6 characters" />
            </fieldset>
            {authError && <p className="auth-error" role="alert">{authError}</p>}
            {authMessage && <p className="auth-message" role="status">{authMessage}</p>}
            <button className="primary-cta auth-submit" type="submit" disabled={authBusy || !isSupabaseConfigured}>
              {authBusy ? "Please wait…" : authMode === "sign-up" ? "Create account" : "Sign in"}
            </button>
          </form>
          <p className="auth-switch">
            {authMode === "sign-up" ? "Already have an account?" : "New to Photos?"}
            <button type="button" disabled={!isSupabaseConfigured} onClick={() => { setAuthMode(authMode === "sign-up" ? "sign-in" : "sign-up"); setAuthError(""); setAuthMessage(""); }}>
              {authMode === "sign-up" ? "Sign in" : "Create account"}
            </button>
          </p>
          <p className="auth-security-note">Your account is private. Photos are stored in Supabase Storage.</p>
          </section>
        </div>
      </main>
    );
  }

  if (libraryLoadError && loadedLibraryUserId !== authUser.id) {
    return (
      <main className="auth-page theme-after-dark">
        <section className="auth-card" role="alert">
          <h1>Could not open your library</h1>
          <p>{libraryLoadError}</p>
          <div className="auth-recovery-actions">
            <button className="primary-cta" onClick={() => setLibraryReloadKey((key) => key + 1)}>Try again</button>
            <button className="outline-button" onClick={signOutAccount}><LogOut size={16} /> Sign out</button>
          </div>
        </section>
      </main>
    );
  }

  return (
    <div
      className={`app-shell ${afterDark ? "theme-after-dark" : ""}`}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {privacyLocked && (
        <div
          className="privacy-lock-screen"
          role="alertdialog"
          aria-modal="true"
          aria-label="Photos hidden while the app was in the background"
          onPointerDown={(event) => {
            if (event.pointerType !== "touch") return;
            privacyTouchPointersRef.current.add(event.pointerId);
            if (privacyTouchPointersRef.current.size >= 5) {
              privacyTouchPointersRef.current.clear();
              setPrivacyLocked(false);
            }
          }}
          onPointerUp={(event) => privacyTouchPointersRef.current.delete(event.pointerId)}
          onPointerCancel={(event) => privacyTouchPointersRef.current.delete(event.pointerId)}
        >
          <div className="privacy-lock-message">
            <strong>Photos hidden</strong>
            <span>Touch the screen with five fingers to reveal them.</span>
          </div>
        </div>
      )}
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
          <button className="avatar" aria-label={`Sign out ${authUser.email}`} title={`Signed in as ${authUser.email}. Click to sign out.`} onClick={signOutAccount}>
            {authUser.email?.[0]?.toUpperCase() || "A"}
          </button>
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
              <div className="storage-copy"><strong>Supabase cloud storage</strong><span>{authUser.email}</span></div>
              <ChevronRight size={17} />
            </button>
            <p className={`storage-usage${librarySaveError || missingMediaCount ? " storage-error" : ""}`}>
              {savingLibrary
                ? "Saving changes to your account…"
                : librarySaveError
                  || (missingMediaCount
                    ? `${missingMediaCount} original ${missingMediaCount === 1 ? "item" : "items"} missing`
                    : `${photos.length} items in your account library`)}
            </p>
          </div>
        </aside>
        {sideOpen && <button className="sidebar-scrim" aria-label="Close menu" onClick={() => setSideOpen(false)} />}

        <main className="main-content">
          {libraryLoadError && loadedLibraryUserId === authUser.id && (
            <div className="library-load-alert" role="alert">
              <Cloud size={18} />
              <span>Showing your recent saved copy. {libraryLoadError}</span>
              <button type="button" onClick={() => setLibraryReloadKey((key) => key + 1)}>Retry</button>
            </div>
          )}
          <div className="page-heading">
            <div>
              <div className="eyebrow">{view === "photos" ? "YOUR LIBRARY" : view === "album" ? "COLLECTION" : "YOUR LIBRARY"}</div>
              <h1>{heading()}</h1>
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
              {view === "photos" && <div className="sort-control">
                <button className="view-toggle" aria-label="Change photo view" title="Change photo view" aria-haspopup="menu" aria-expanded={viewMenuOpen} onClick={() => setViewMenuOpen(!viewMenuOpen)}><LayoutGrid size={18} /><ChevronDown size={14} /></button>
                {viewMenuOpen && <div className="sort-menu" role="menu">
                  <p>PHOTO LAYOUT</p>
                  {[["masonry", "Masonry view"], ["grid", "Grid view"]].map(([layout, label]) => (
                    <button key={layout} role="menuitemradio" aria-checked={photoLayout === layout} className={`sort-option ${photoLayout === layout ? "selected" : ""}`} onClick={() => { setPhotoLayout(layout); setViewMenuOpen(false); }}>
                      <span>{label}</span>{photoLayout === layout && <Check size={16} />}
                    </button>
                  ))}
                </div>}
              </div>}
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

          {librarySaveError && (
            <div className="library-save-alert" role="alert">
              <Cloud size={19} />
              <div><strong>Some images haven’t been saved</strong><span>{librarySaveError}</span></div>
              <button type="button" onClick={retryLibrarySave} disabled={savingLibrary}>
                {savingLibrary ? "Retrying…" : "Retry save"}
              </button>
            </div>
          )}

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
              <div className="feature-intro"><span className="feature-icon"><Users size={22} /></span><div><h2>Find photos by who’s in them</h2><p>Face analysis runs on this device. Face groups are stored with your private account library.</p></div></div>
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
                      <img src={person.avatarSrc} alt="" loading="lazy" decoding="async" style={{ objectPosition: person.avatarPosition }} />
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
            <section className="feature-page"><div className="feature-intro"><span className="feature-icon"><SlidersHorizontal size={22} /></span><div><h2>Make your library your own</h2><p>Helpful tools for organizing and managing your photos.</p></div></div><div className="utility-grid">{[[Image, "Tag photos", "Identify objects privately on this device"], [Sparkles, "Create", "Make a collage, animation, or movie"], [Archive, "Archive", "Hide photos from your main view"], [Trash2, "Recently deleted", "Restore items you recently deleted"], [Cloud, "Free up space", "Remove backed-up items from your device"]].map(([Icon, title, copy]) => <button className="utility-card" key={title} disabled={title === "Tag photos" && (tagScan.running || photosToTag.length === 0)} onClick={() => title === "Tag photos" ? scanForTags() : title === "Archive" ? navigate("archive") : title === "Recently deleted" ? navigate("trash") : setNotice(`${title} is ready to use`)}><span><Icon size={21} /></span><strong>{title === "Tag photos" && photosToTag.length === 0 ? "Photos tagged" : title}</strong><p>{title === "Tag photos" && photosToTag.length > 0 ? `${copy} · ${photosToTag.length} ready` : copy}</p><ChevronRight size={17} /></button>)}</div>{tagScan.running && <div className="face-scan-progress" aria-live="polite"><span>{tagScan.completed === 0 ? "Loading local object recognition model…" : `Tagging photo ${tagScan.completed} of ${tagScan.total}`}</span><progress value={tagScan.completed} max={tagScan.total} /></div>}</section>
          )}

          {view === "backup" && (
            <section className="feature-page backup-page">
              <div className="feature-intro"><span className="feature-icon"><Cloud size={22} /></span><div><h2>Your private cloud library</h2><p>Photos and library details are stored in Supabase under your signed-in account.</p></div></div>
              <div className="backup-connected-notice">
                <Check size={19} />
                <div><strong>Signed in as {authUser.email}</strong><p>Your photo metadata is protected by account-level database policies. Uploaded media is in a private bucket and is not public.</p></div>
                <span>CONNECTED</span>
              </div>
              <div className="backup-provider-card">
                <span className="storage-icon"><Cloud size={19} /></span>
                <div><strong>Supabase Auth + Storage</strong><small>Cloud library sync is automatic while you are signed in.</small></div>
                <span className="provider-status provider-connected">Active</span>
              </div>
              <div className="backup-options-card">
                <div className="backup-option-row">
                  <div><strong>Account</strong><small>{authUser.email}</small></div>
                  <button className="outline-button" onClick={signOutAccount}><LogOut size={16} /> Sign out</button>
                </div>
                <div className="backup-option-row">
                  <div><strong>Cloud library</strong><small>{photos.length} items and {albums.filter((album) => !album.smart).length} albums in this account.</small></div>
                  <span className="provider-status provider-connected">Private</span>
                </div>
              </div>
              <p className="backup-footnote">Sign in with this account on your phone or laptop to access the same library. Supabase project storage limits and usage apply. Configure Google sign-in, email confirmation, and allowed redirect URLs in your Supabase project.</p>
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
                  <div className={`photo-grid ${photoLayout === "grid" ? "photo-grid-grid" : ""}`}>
                    {group.map((photo) => (
                      <article key={photo.id} className={`photo-card ${selected.includes(photo.id) ? "photo-selected" : ""}`} onClick={() => selected.length ? toggleSelected(photo.id) : view === "trash" ? null : openPhoto(photo)}>
                        {photo.mediaMissing
                          ? <div className="missing-media-preview" role="img" aria-label={`${photo.title}: original unavailable`}><Image size={25} /><span>Original unavailable</span></div>
                          : photo.type === "video"
                            ? <video src={photo.src} muted playsInline preload="metadata" aria-label={photo.title} />
                            : <img
                              src={photo.thumbnailSrc || photo.src}
                              alt={photo.title}
                              loading={prioritizedPhotoIds.has(photo.id) ? "eager" : "lazy"}
                              decoding="async"
                            />}
                        {photo.type === "video" && <span className="video-badge">▶ VIDEO</span>}
                        <button className={`select-check ${selected.includes(photo.id) ? "checked" : ""}`} aria-label={selected.includes(photo.id) ? "Deselect photo" : "Select photo"} onClick={(event) => { event.stopPropagation(); toggleSelected(photo.id); }}>{selected.includes(photo.id) && <Check size={15} />}</button>
                        <button className="photo-more" aria-label="More options" onClick={(event) => { event.stopPropagation(); setMenuPhoto(menuPhoto === photo.id ? null : photo.id); }}><MoreHorizontal size={18} /></button>
                        {menuPhoto === photo.id && <div className="photo-menu" onClick={(event) => event.stopPropagation()}>
                          {view === "trash" ? <>
                            <button onClick={() => { restorePhoto(photo.id); setMenuPhoto(null); }}><RotateCcw size={16} /> Restore</button>
                            <button onClick={() => { setPhotos((current) => current.filter((p) => p.id !== photo.id)); setMenuPhoto(null); setNotice("Photo permanently deleted"); }}><Trash2 size={16} /> Delete forever</button>
                          </> : <>
                            {(photo.fileBlob || photo.storagePath) && <button onClick={() => { downloadPhoto(photo); setMenuPhoto(null); }}><Download size={16} /> {photo.edited ? "Download edited copy" : "Download original"}</button>}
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
              {currentPhoto.type !== "video" && !currentPhoto.mediaMissing && <button aria-label="Edit photo" onClick={(event) => { event.stopPropagation(); openEditor(); }}><SlidersHorizontal size={19} /></button>}
              {(currentPhoto.fileBlob || currentPhoto.storagePath) && <button aria-label={currentPhoto.edited ? "Download edited copy" : "Download original"} title={currentPhoto.edited ? "Download edited copy" : "Download original"} onClick={(event) => { event.stopPropagation(); downloadPhoto(currentPhoto); }}><Download size={19} /></button>}
              <button aria-label={slideshowPlaying ? "Pause slideshow" : "Start slideshow"} title={slideshowPlaying ? "Pause slideshow" : "Start slideshow"} disabled={editorOpen || visiblePhotos.length < 2} onClick={(event) => { event.stopPropagation(); setSlideshowPlaying((playing) => !playing); }}>{slideshowPlaying ? <Pause size={19} /> : <Play size={19} />}</button>
              <button aria-label="Add to favorites" onClick={(event) => { event.stopPropagation(); toggleFavorite(currentPhoto.id); }}><Heart size={20} fill={currentPhoto.favorite ? "currentColor" : "none"} /></button>
              <button aria-label="Share" onClick={(event) => { event.stopPropagation(); sharePhoto(currentPhoto); }}><Share2 size={20} /></button>
              <button aria-label="More information" onClick={(event) => { event.stopPropagation(); setShowInfo(!showInfo); }}><Info size={20} /></button>
              <button aria-label="More options" onClick={(event) => { event.stopPropagation(); setNotice("More photo options"); }}><Ellipsis size={22} /></button>
            </div>
          </div>
          {!editorOpen && <button className="viewer-arrow viewer-prev" aria-label="Previous photo" onClick={(event) => { event.stopPropagation(); stepPhoto(-1); }}><ChevronLeft size={26} /></button>}
          <div
            className={`viewer-stage ${zoomLevel > 1 && !editorOpen ? "viewer-stage-zoomed" : ""} ${editorOpen ? "editor-stage" : ""} ${currentPhoto.type !== "video" && !editorOpen ? "viewer-stage-touch-zoom" : ""}`}
            onClick={(event) => event.stopPropagation()}
            onWheel={handleViewerWheel}
            onPointerDown={handleViewerPointerDown}
            onPointerMove={handleViewerPointerMove}
            onPointerUp={handleViewerPointerEnd}
            onPointerCancel={handleViewerPointerEnd}
          >
            {currentPhoto.mediaMissing
              ? <div className="missing-media-viewer" role="img" aria-label={`${currentPhoto.title}: original unavailable`}><Image size={44} /><span>Original file unavailable in cloud storage</span></div>
              : currentPhoto.type === "video"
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
                <section className="photo-tags-section" aria-label="Photo tags">
                  <div className="photo-tags-heading"><strong>Tags</strong><button type="button" onClick={() => scanForTags(currentPhoto.id)} disabled={tagScan.running || currentPhoto.type === "video" || currentPhoto.mediaMissing || !(currentPhoto.fileBlob || currentPhoto.storagePath)}>{tagScan.running ? "Scanning…" : currentPhoto.tagsAnalyzedAt ? "Analyze again" : "Find tags"}</button></div>
                  {currentPhoto.tags?.length
                    ? <div className="photo-tags">{currentPhoto.tags.map((tag) => <span className="photo-tag" key={tag}>{tag}</span>)}</div>
                    : <p className="photo-tags-empty">{currentPhoto.tagsAnalyzedAt ? "No recognizable objects found." : "Recognize objects in this photo. Analysis stays on this device."}</p>}
                </section>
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
            <div className="photo-picker-list">{photos.filter((photo) => !photo.trashed && !photo.archived && !(photo.albums || []).includes(activeAlbum.id)).map((photo) => <button key={photo.id} className={pickerSelected.includes(photo.id) ? "picker-photo picker-photo-selected" : "picker-photo"} onClick={() => setPickerSelected((current) => current.includes(photo.id) ? current.filter((id) => id !== photo.id) : [...current, photo.id])}>{photo.mediaMissing ? <span className="missing-media-picker"><Image size={20} /></span> : photo.type === "video" ? <video src={photo.src} muted playsInline preload="metadata" /> : <img src={photo.thumbnailSrc || photo.src} alt="" loading="lazy" decoding="async" />}<span className="picker-photo-check">{pickerSelected.includes(photo.id) && <Check size={14} />}</span></button>)}</div>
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
