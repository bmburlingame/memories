import { Image as ExpoImage } from "expo-image";
import * as SecureStore from "expo-secure-store";
import { StatusBar } from "expo-status-bar";
import { useVideoPlayer, VideoView } from "expo-video";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  type ScrollViewInstance,
} from "react-native";
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { api, setUnauthorizedHandler } from "./src/api";
import { getToken, signIn, signOut } from "./src/auth";
import { saveAssetToDevice, shareAsset } from "./src/device-files";
import { getDeviceId, loadHideUploaded, saveHideUploaded } from "./src/device-uploads";
import { hapticDelete, hapticSelect } from "./src/haptics";
import {
  loadDeviceLibrary,
  requestLibraryAccess,
  resolveLocalFile,
  type DeviceAsset,
} from "./src/library";
import { FaceCrop, groupPeople, NameSheet, type NameTarget } from "./src/people";
import { colors } from "./src/theme";
import { mediaUrl, tilePlaceholderLabel, type AssetFace, type AssetView, type Folder, type Person } from "./src/types";
import { uploadLocalFile, type UploadItem, type UploadState } from "./src/upload";
import { uploadedMatcher } from "./src/uploaded-files";
import { hasResolvedVideoThumbnail, peekVideoThumbnail, resolveVideoThumbnail } from "./src/video-thumb";

type Tab = "timeline" | "albums" | "upload" | "search" | "people" | "favorites";
type TimelineGrouping = "day" | "month";

const GROUPING_KEY = "photovault.timelineGrouping";

function dayLabel(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
}

function monthLabel(key: string) {
  const [year, month] = key.split("-").map(Number);
  if (!year || !month) return key;
  return new Date(year, month - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

function groupTitle(iso: string, grouping: TimelineGrouping, key: string) {
  return grouping === "month" ? monthLabel(key) : dayLabel(iso);
}

function groupByCapture(items: AssetView[], grouping: TimelineGrouping) {
  const map = new Map<string, AssetView[]>();
  for (const item of items) {
    const key = grouping === "month" ? item.capturedAt.slice(0, 7) : item.capturedAt.slice(0, 10);
    map.set(key, [...(map.get(key) ?? []), item]);
  }
  return [...map.entries()];
}

function parseGrouping(value: string | null): TimelineGrouping {
  return value === "month" ? "month" : "day";
}

async function loadGrouping(): Promise<TimelineGrouping> {
  try {
    return parseGrouping(await SecureStore.getItemAsync(GROUPING_KEY));
  } catch {
    return "day";
  }
}

function persistGrouping(grouping: TimelineGrouping) {
  SecureStore.setItemAsync(GROUPING_KEY, grouping).catch(() => undefined);
}

function countLabel(items: AssetView[], filter: string) {
  const count = items.length;
  const photosOnly = filter === "photo" || items.every((item) => item.type === "photo");
  const videosOnly = filter === "video" || items.every((item) => item.type === "video");
  if (photosOnly) return `${count} photo${count === 1 ? "" : "s"}`;
  if (videosOnly) return `${count} video${count === 1 ? "" : "s"}`;
  return `${count} item${count === 1 ? "" : "s"}`;
}

function matchesQuery(item: AssetView, query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const scanBits = [
    item.searchText ?? "",
    ...(item.scan?.labels.map((label) => label.name) ?? []),
    ...(item.scan?.objects.map((label) => label.name) ?? []),
    ...(item.scan?.text.map((line) => line.text) ?? []),
  ].join(" ").toLowerCase();
  return item.fileName.toLowerCase().includes(needle)
    || dayLabel(item.capturedAt).toLowerCase().includes(needle)
    || item.capturedAt.toLowerCase().includes(needle)
    || scanBits.includes(needle);
}

function scanStatusLabel(asset: AssetView) {
  const status = asset.scan?.status ?? asset.enrichStatus;
  if (status === "ready") return asset.scan?.source === "local-dev" ? "Local development scan complete" : "Scan complete";
  if (status === "failed") return "Scan failed";
  if (status === "skipped" || status === "disabled") return "Not scanned yet";
  return "Scan pending";
}

function takenLabel(asset: AssetView) {
  const taken = new Date(asset.capturedAt).toLocaleString();
  if (asset.capturedAtSource === "upload" || (!asset.capturedAtSource && asset.capturedAt === asset.uploadedAt)) {
    return `${taken} (from upload time; no capture date found)`;
  }
  return taken;
}

function viewerDateLabel(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
}

function viewerTimeLabel(iso: string) {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function durationLabel(seconds: number | null) {
  if (!seconds) return null;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60).toString().padStart(2, "0");
  return `${minutes}:${rest}`;
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function locationLabel(asset: AssetView) {
  if (!asset.gps) return null;
  return `${asset.gps.lat.toFixed(5)}, ${asset.gps.lon.toFixed(5)}`;
}

function columnsForDay(count: number) {
  if (count <= 1) return 1;
  if (count === 2 || count === 4) return 2;
  return 3;
}

async function loadAllLiveAssets() {
  const items: AssetView[] = [];
  let cursor: string | null = null;
  do {
    const params = new URLSearchParams({ sort: "captured", order: "desc" });
    if (cursor) params.set("cursor", cursor);
    const page = await api.listAssets(params);
    items.push(...page.items);
    cursor = page.cursor;
  } while (cursor);
  return items;
}

async function loadFavoriteAssets() {
  const items: AssetView[] = [];
  let cursor: string | null = null;
  do {
    const params = new URLSearchParams({ sort: "captured", order: "desc", favorite: "true" });
    if (cursor) params.set("cursor", cursor);
    const page = await api.listAssets(params);
    items.push(...page.items);
    cursor = page.cursor;
  } while (cursor);
  return items.filter((item) => Boolean(item.favorite));
}

function confirmDelete(count: number, noun: string, onConfirm: () => void) {
  Alert.alert(
    count === 1 ? `Delete this ${noun}?` : `Delete ${count} items?`,
    `${count === 1 ? "It" : "They"} will move to Trash. You can restore ${count === 1 ? "it" : "them"} from Trash on the web app.`,
    [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: onConfirm },
    ],
  );
}

function VideoStage({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, (instance) => {
    instance.loop = false;
  });
  return <VideoView player={player} style={styles.stageMedia} nativeControls />;
}

function VideoFrameThumb({ cacheKey, uri }: { cacheKey: string; uri: string }) {
  const [thumb, setThumb] = useState(() => peekVideoThumbnail(cacheKey));
  const [resolving, setResolving] = useState(() => !hasResolvedVideoThumbnail(cacheKey));

  useEffect(() => {
    const cached = peekVideoThumbnail(cacheKey);
    if (cached || hasResolvedVideoThumbnail(cacheKey)) {
      setThumb(cached);
      setResolving(false);
      return;
    }
    let cancelled = false;
    setResolving(true);
    resolveVideoThumbnail(cacheKey, uri)
      .then((next) => {
        if (cancelled) return;
        setThumb(next);
        setResolving(false);
      })
      .catch(() => {
        if (cancelled) return;
        setThumb(undefined);
        setResolving(false);
      });
    return () => {
      cancelled = true;
    };
  }, [cacheKey]);

  if (thumb) return <ExpoImage source={thumb} style={styles.tileImage} contentFit="cover" />;
  if (resolving) {
    return (
      <View style={styles.tileSpinner}>
        <ActivityIndicator color={colors.navy} size="small" />
      </View>
    );
  }
  return null;
}

// Draws a vault item's thumbnail, falling back to a frame from the video itself.
function VaultThumb({ asset, onFailedChange }: { asset: AssetView; onFailedChange?: (failed: boolean) => void }) {
  const latest = stillSource(asset, "thumb") ?? (asset.type === "video" ? stillSource(asset, "poster") : null);
  const [source, setSource] = useState(latest);
  const [failed, setFailed] = useState(false);
  const proxy = asset.type === "video" ? mediaUrl(asset, "proxy") : null;

  // Keep the first URL that works. Only a new image, or a retry after a failure, needs a fresh one.
  useEffect(() => {
    if (!latest || (latest.cacheKey === source?.cacheKey && !failed)) return;
    if (failed && asset.type === "video" && latest.cacheKey === source?.cacheKey) return;
    setSource(latest);
    setFailed(false);
    onFailedChange?.(false);
  }, [latest?.uri]);

  if (source && !failed) {
    return (
      <ExpoImage
        source={source}
        style={styles.tileImage}
        contentFit="cover"
        onError={() => {
          setFailed(true);
          onFailedChange?.(true);
        }}
      />
    );
  }
  return proxy ? <VideoFrameThumb cacheKey={asset.id} uri={proxy} /> : null;
}

function TimelineTile({
  item,
  style,
  onPress,
  onLongPress,
  selected,
  selecting,
  overflow = 0,
  children,
}: {
  item: AssetView;
  style: object;
  onPress: () => void;
  onLongPress?: () => void;
  selected?: boolean;
  selecting?: boolean;
  overflow?: number;
  children?: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  const label = tilePlaceholderLabel(item, failed);

  return (
    <Pressable
      style={[styles.mosaicTile, style]}
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={280}
      accessibilityRole="button"
      accessibilityLabel={item.fileName}
    >
      {item.status === "ready" ? <VaultThumb asset={item} onFailedChange={setFailed} /> : null}
      {label ? (
        <View style={styles.tilePlaceholder}>
          <Text style={styles.tileNote}>{label}</Text>
        </View>
      ) : null}
      {children}
      {selecting ? (
        <View style={[styles.checkMark, selected && styles.checkMarkOn]}>
          {selected ? <Text style={styles.checkMarkLabel}>✓</Text> : null}
        </View>
      ) : item.favorite ? (
        <Text style={styles.favoriteBadge}>♥</Text>
      ) : null}
      {overflow > 0 ? (
        <View style={styles.overflowBadge}>
          <Text style={styles.overflowLabel}>+{overflow}</Text>
        </View>
      ) : item.type === "video" && durationLabel(item.durationSec) ? (
        <Text style={styles.badge}>{durationLabel(item.durationSec)}</Text>
      ) : null}
    </Pressable>
  );
}

function SearchIcon({ active = false }: { active?: boolean }) {
  const color = active ? colors.navy : colors.navySoft;
  return (
    <View style={styles.searchIcon}>
      <View style={[styles.searchLens, { borderColor: color }]} />
      <View style={[styles.searchHandle, { backgroundColor: color }]} />
    </View>
  );
}

function ProfileIcon() {
  return (
    <View style={styles.profileGlyph}>
      <View style={styles.profileHead} />
      <View style={styles.profileBody} />
    </View>
  );
}

function TimelineGlyph({ active }: { active: boolean }) {
  const color = active ? colors.navy : colors.navySoft;
  return (
    <View style={styles.timelineGlyph}>
      <View style={[styles.timelineGlyphCell, { borderColor: color }]} />
      <View style={[styles.timelineGlyphCell, { borderColor: color }]} />
      <View style={[styles.timelineGlyphCell, { borderColor: color }]} />
      <View style={[styles.timelineGlyphCell, { borderColor: color }]} />
    </View>
  );
}

function AlbumsGlyph({ active }: { active: boolean }) {
  const color = active ? colors.navy : colors.navySoft;
  return (
    <View style={[styles.albumsGlyph, { borderColor: color }]}>
      <View style={[styles.albumsGlyphInner, { borderColor: color }]} />
    </View>
  );
}

function PeopleGlyph({ active }: { active: boolean }) {
  const color = active ? colors.navy : colors.navySoft;
  return (
    <View style={styles.peopleGlyph}>
      <View style={[styles.peopleGlyphHead, { borderColor: color }]} />
      <View style={[styles.peopleGlyphBody, { borderColor: color }]} />
    </View>
  );
}

function GearIcon() {
  return (
    <View style={styles.gearIcon}>
      <View style={styles.gearRing} />
      <View style={styles.gearHub} />
    </View>
  );
}

function RefreshGlyph() {
  return (
    <View style={styles.refreshIcon}>
      <View style={styles.refreshArc} />
      <View style={styles.refreshHead} />
    </View>
  );
}

function UploadGlyph() {
  return (
    <View style={styles.uploadGlyph}>
      <View style={styles.uploadGlyphStem} />
      <View style={styles.uploadGlyphHead} />
      <View style={styles.uploadGlyphBase} />
    </View>
  );
}

function BackupGlyph({ state }: { state: "ok" | "uploading" | "error" }) {
  const color = state === "error" ? colors.danger : state === "uploading" ? colors.copper : colors.forest;
  return (
    <View style={styles.backupGlyph}>
      <View style={[styles.backupCloud, { borderColor: color }]} />
      {state === "ok" ? <Text style={[styles.backupMark, { color }]}>✓</Text> : null}
      {state === "error" ? <Text style={[styles.backupMark, { color }]}>!</Text> : null}
    </View>
  );
}

const GRID_GAP = 4;
const MOSAIC_GAP = 8;

function DayGrid({
  items,
  width,
  selecting,
  selected,
  onOpen,
  onToggle,
  onEnterSelect,
}: {
  items: AssetView[];
  width: number;
  selecting: boolean;
  selected: Set<string>;
  onOpen: (id: string) => void;
  onToggle: (id: string) => void;
  onEnterSelect: (id: string) => void;
}) {
  if (width <= 0 || !items.length) return null;
  const columns = columnsForDay(items.length);
  const size = columns === 1 ? width : (width - GRID_GAP * (columns - 1)) / columns;
  const height = columns === 1 ? Math.round(width * 0.72) : size;

  return (
    <View style={styles.dayGrid}>
      {items.map((item) => (
        <TimelineTile
          key={item.id}
          item={item}
          style={{ width: size, height }}
          selecting={selecting}
          selected={selected.has(item.id)}
          onPress={() => (selecting ? onToggle(item.id) : onOpen(item.id))}
          onLongPress={() => onEnterSelect(item.id)}
        />
      ))}
    </View>
  );
}

function DayMosaic({
  items,
  width,
  expanded,
  selecting,
  selected,
  onOpen,
  onToggle,
  onEnterSelect,
  onExpand,
}: {
  items: AssetView[];
  width: number;
  expanded: boolean;
  selecting: boolean;
  selected: Set<string>;
  onOpen: (id: string) => void;
  onToggle: (id: string) => void;
  onEnterSelect: (id: string) => void;
  onExpand: () => void;
}) {
  if (width <= 0 || !items.length) return null;

  const collapsed = !expanded && !selecting && items.length > 3;
  const visible = collapsed ? items.slice(0, 3) : items;
  const overflow = collapsed ? items.length - 3 : 0;
  const count = visible.length;
  const press = (id: string) => (selecting ? onToggle(id) : onOpen(id));

  if (count === 1) {
    return (
      <TimelineTile
        item={visible[0]}
        style={{ width, height: Math.round(width * 0.52) }}
        selecting={selecting}
        selected={selected.has(visible[0].id)}
        onPress={() => press(visible[0].id)}
        onLongPress={() => onEnterSelect(visible[0].id)}
      />
    );
  }

  if (count === 2) {
    const size = (width - MOSAIC_GAP) / 2;
    return (
      <View style={styles.mosaicRow}>
        {visible.map((item) => (
          <TimelineTile
            key={item.id}
            item={item}
            style={{ width: size, height: size }}
            selecting={selecting}
            selected={selected.has(item.id)}
            onPress={() => press(item.id)}
            onLongPress={() => onEnterSelect(item.id)}
          />
        ))}
      </View>
    );
  }

  if (count === 3 && !collapsed) {
    const size = (width - MOSAIC_GAP * 2) / 3;
    return (
      <View style={styles.mosaicRow}>
        {visible.map((item) => (
          <TimelineTile
            key={item.id}
            item={item}
            style={{ width: size, height: size }}
            selecting={selecting}
            selected={selected.has(item.id)}
            onPress={() => press(item.id)}
            onLongPress={() => onEnterSelect(item.id)}
          />
        ))}
      </View>
    );
  }

  const right = Math.round((width - MOSAIC_GAP) * 0.36);
  const left = width - MOSAIC_GAP - right;
  const featuredHeight = left;
  const smallHeight = (featuredHeight - MOSAIC_GAP) / 2;
  const rest = collapsed ? [] : visible.slice(3);
  const restSize = rest.length ? (width - MOSAIC_GAP * 2) / 3 : 0;

  return (
    <View style={{ gap: MOSAIC_GAP }}>
      <View style={styles.mosaicRow}>
        <TimelineTile
          item={visible[0]}
          style={{ width: left, height: featuredHeight }}
          selecting={selecting}
          selected={selected.has(visible[0].id)}
          onPress={() => press(visible[0].id)}
          onLongPress={() => onEnterSelect(visible[0].id)}
        />
        <View style={{ gap: MOSAIC_GAP }}>
          <TimelineTile
            item={visible[1]}
            style={{ width: right, height: smallHeight }}
            selecting={selecting}
            selected={selected.has(visible[1].id)}
            onPress={() => press(visible[1].id)}
            onLongPress={() => onEnterSelect(visible[1].id)}
          />
          <TimelineTile
            item={visible[2]}
            style={{ width: right, height: smallHeight }}
            overflow={overflow}
            selecting={selecting}
            selected={selected.has(visible[2].id)}
            onPress={() => (overflow ? onExpand() : press(visible[2].id))}
            onLongPress={() => onEnterSelect(visible[2].id)}
          />
        </View>
      </View>
      {rest.length ? (
        <View style={styles.mosaicWrap}>
          {rest.map((item) => (
            <TimelineTile
              key={item.id}
              item={item}
              style={{ width: restSize, height: restSize }}
              selecting={selecting}
              selected={selected.has(item.id)}
              onPress={() => press(item.id)}
              onLongPress={() => onEnterSelect(item.id)}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <RootApp />
    </SafeAreaProvider>
  );
}

// Keeps a tab laid out while hidden, so its photos and scroll position are still there on return.
function KeptScreen({ active, children }: { active: boolean; children: ReactNode }) {
  return (
    <View
      style={[StyleSheet.absoluteFill, !active && styles.keptHidden]}
      pointerEvents={active ? "auto" : "none"}
      accessibilityElementsHidden={!active}
      importantForAccessibility={active ? "auto" : "no-hide-descendants"}
    >
      {children}
    </View>
  );
}

function RootApp() {
  const insets = useSafeAreaInsets();
  const [ready, setReady] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [tab, setTab] = useState<Tab>("timeline");
  const [uploadVisited, setUploadVisited] = useState(false);
  const [viewerId, setViewerId] = useState<string | null>(null);
  // Outlives viewerId so the sheet keeps its content while it slides away.
  const [viewerContentId, setViewerContentId] = useState<string | null>(null);
  const [queue, setQueue] = useState<UploadItem[]>([]);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [albumPickerIds, setAlbumPickerIds] = useState<string[] | null>(null);
  const [toast, setToast] = useState<{ ids: string[]; message: string } | null>(null);
  const [libraryTick, setLibraryTick] = useState(0);
  const [grouping, setGrouping] = useState<TimelineGrouping>("day");

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    setUnauthorizedHandler(() => setSignedIn(false));
    Promise.all([getToken(), loadGrouping()]).then(([token, storedGrouping]) => {
      setSignedIn(Boolean(token));
      setGrouping(storedGrouping);
      setReady(true);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const openViewer = useCallback((id: string) => {
    setViewerContentId(id);
    setViewerId(id);
  }, []);

  const closeViewer = useCallback(() => {
    setAlbumPickerIds(null);
    setViewerId(null);
  }, []);

  const changeGrouping = useCallback((next: TimelineGrouping) => {
    setGrouping(next);
    persistGrouping(next);
  }, []);

  const enterSelect = useCallback((id?: string) => {
    hapticSelect();
    setSelecting(true);
    if (id) setSelected(new Set([id]));
  }, []);

  const cancelSelect = useCallback(() => {
    setSelecting(false);
    setSelected(new Set());
  }, []);

  const toggleSelected = useCallback((id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  async function deleteIds(ids: string[]) {
    if (!ids.length) return;
    hapticDelete();
    for (const id of ids) await api.deleteAsset(id);
    setToast({ ids, message: ids.length === 1 ? "Moved to Trash" : `${ids.length} items moved to Trash` });
    cancelSelect();
    setLibraryTick((value) => value + 1);
  }

  async function undoDelete() {
    if (!toast) return;
    for (const id of toast.ids) await api.restoreAsset(id);
    setToast(null);
    setLibraryTick((value) => value + 1);
  }

  async function favoriteIds(ids: string[], favorite = true) {
    for (const id of ids) await api.setFavorite(id, favorite);
    setLibraryTick((value) => value + 1);
  }

  async function saveIds(ids: string[]) {
    for (const id of ids) {
      const detail = await api.getAsset(id);
      await saveAssetToDevice(detail.asset);
    }
    setToast({ ids: [], message: ids.length === 1 ? "Saved to this device" : `${ids.length} items saved to this device` });
  }

  if (!ready) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.copper} />
      </View>
    );
  }

  if (!signedIn) {
    return <SignInScreen onSignedIn={() => setSignedIn(true)} />;
  }

  return (
    <SafeAreaView style={styles.shell} edges={["top", "left", "right"]}>
      <StatusBar style="dark" />
      <View style={styles.body}>
        <KeptScreen active={tab === "timeline"}>
          <TimelineScreen
            active={tab === "timeline"}
            selecting={selecting}
            selected={selected}
            libraryTick={libraryTick}
            queue={queue}
            grouping={grouping}
            onGroupingChange={changeGrouping}
            onOpen={openViewer}
            onSignOut={async () => { await signOut(); setSignedIn(false); }}
            onEnterSelect={enterSelect}
            onCancelSelect={cancelSelect}
            onToggle={toggleSelected}
            onOpenSearch={() => { cancelSelect(); setTab("search"); }}
            onOpenFavorites={() => { cancelSelect(); setTab("favorites"); }}
          />
        </KeptScreen>
        {tab === "albums" && <AlbumsScreen libraryTick={libraryTick} onOpen={openViewer} />}
        {uploadVisited ? (
          <KeptScreen active={tab === "upload"}>
            <UploadScreen active={tab === "upload"} queue={queue} setQueue={setQueue} />
          </KeptScreen>
        ) : null}
        {tab === "search" && <SearchScreen libraryTick={libraryTick} onOpen={openViewer} />}
        {tab === "people" && (
          <PeopleScreen
            libraryTick={libraryTick}
            onOpen={openViewer}
            onChanged={() => setLibraryTick((value) => value + 1)}
            onNotice={(message) => setToast({ ids: [], message })}
          />
        )}
        {tab === "favorites" && (
          <FavoritesScreen
            onBack={() => setTab("timeline")}
            libraryTick={libraryTick}
            grouping={grouping}
            onGroupingChange={changeGrouping}
            onOpen={openViewer}
          />
        )}
      </View>
      {selecting && tab === "timeline" ? (
        <View style={[styles.actionBar, { paddingBottom: Math.max(insets.bottom, 10) }]}>
          <ActionBarButton label="Add to album" onPress={() => selected.size && setAlbumPickerIds([...selected])} />
          <ActionBarButton label="Save to device" onPress={() => saveIds([...selected]).catch((err) => setToast({ ids: [], message: err instanceof Error ? err.message : "Could not save" }))} />
          <ActionBarButton label="Favorite" onPress={() => favoriteIds([...selected]).then(cancelSelect).catch(() => undefined)} />
          <ActionBarButton label="Delete" danger onPress={() => {
            const ids = [...selected];
            if (!ids.length) return;
            confirmDelete(ids.length, "item", () => {
              deleteIds(ids).catch((err) => setToast({ ids: [], message: err instanceof Error ? err.message : "Could not delete" }));
            });
          }} />
        </View>
      ) : (
        <View style={[styles.tabBar, { paddingBottom: Math.max(insets.bottom, 8) }]}>
          <Pressable style={styles.tabItem} onPress={() => { cancelSelect(); setTab("timeline"); }} accessibilityRole="button" accessibilityLabel="Timeline">
            <TimelineGlyph active={tab === "timeline"} />
            <Text style={[styles.tabLabel, tab === "timeline" && styles.tabLabelActive]}>Timeline</Text>
          </Pressable>
          <Pressable style={styles.tabItem} onPress={() => { cancelSelect(); setTab("albums"); }} accessibilityRole="button" accessibilityLabel="Albums">
            <AlbumsGlyph active={tab === "albums"} />
            <Text style={[styles.tabLabel, tab === "albums" && styles.tabLabelActive]}>Albums</Text>
          </Pressable>
          <View style={styles.tabCenter}>
            <Pressable
              style={[styles.uploadFab, tab === "upload" && styles.uploadFabActive]}
              onPress={() => { cancelSelect(); setUploadVisited(true); setTab("upload"); }}
              accessibilityRole="button"
              accessibilityLabel="Upload"
            >
              <Text style={styles.uploadFabLabel}>+</Text>
            </Pressable>
          </View>
          <Pressable style={styles.tabItem} onPress={() => { cancelSelect(); setTab("search"); }} accessibilityRole="button" accessibilityLabel="Search">
            <SearchIcon active={tab === "search"} />
            <Text style={[styles.tabLabel, tab === "search" && styles.tabLabelActive]}>Search</Text>
          </Pressable>
          <Pressable style={styles.tabItem} onPress={() => { cancelSelect(); setTab("people"); }} accessibilityRole="button" accessibilityLabel="People">
            <PeopleGlyph active={tab === "people"} />
            <Text style={[styles.tabLabel, tab === "people" && styles.tabLabelActive]}>People</Text>
          </Pressable>
        </View>
      )}
      <Modal
        visible={viewerId !== null}
        animationType="slide"
        presentationStyle="pageSheet"
        allowSwipeDismissal
        onRequestClose={closeViewer}
      >
        {viewerContentId ? (
          <ViewerScreen
            key={viewerContentId}
            initialId={viewerContentId}
            onClose={closeViewer}
            onChanged={() => setLibraryTick((value) => value + 1)}
            onAddToAlbum={(id) => setAlbumPickerIds([id])}
            onDeleted={(id) => {
              setToast({ ids: [id], message: "Moved to Trash" });
              closeViewer();
              setLibraryTick((value) => value + 1);
            }}
            albumPicker={viewerId && albumPickerIds ? (
              <AlbumPicker
                ids={albumPickerIds}
                onClose={() => setAlbumPickerIds(null)}
                onAdded={() => {
                  setAlbumPickerIds(null);
                  setLibraryTick((value) => value + 1);
                }}
              />
            ) : null}
          />
        ) : null}
      </Modal>
      {albumPickerIds && !viewerId ? (
        <AlbumPicker
          ids={albumPickerIds}
          onClose={() => setAlbumPickerIds(null)}
          onAdded={() => {
            setAlbumPickerIds(null);
            cancelSelect();
            setLibraryTick((value) => value + 1);
          }}
        />
      ) : null}
      {toast ? (
        <View style={[styles.toast, { bottom: 88 + insets.bottom }]}>
          <Text style={styles.toastCopy}>{toast.message}</Text>
          {toast.ids.length ? (
            <Pressable style={styles.toastActionHit} onPress={() => undoDelete().catch(() => undefined)} accessibilityRole="button" accessibilityLabel="Undo delete">
              <Text style={styles.toastAction}>Undo</Text>
            </Pressable>
          ) : null}
          <Pressable style={styles.toastActionHit} onPress={() => setToast(null)} accessibilityRole="button" accessibilityLabel="Dismiss">
            <Text style={styles.toastAction}>OK</Text>
          </Pressable>
        </View>
      ) : null}
    </SafeAreaView>
  );
}

function GroupingToggle({ value, onChange }: { value: TimelineGrouping; onChange: (value: TimelineGrouping) => void }) {
  return (
    <View style={styles.groupingTrack}>
      {(["day", "month"] as const).map((option) => (
        <Pressable
          key={option}
          style={[styles.groupingChip, value === option && styles.groupingChipActive]}
          onPress={() => onChange(option)}
          accessibilityRole="button"
          accessibilityLabel={option === "day" ? "Daily" : "Monthly"}
          accessibilityState={{ selected: value === option }}
        >
          <Text style={[styles.groupingChipLabel, value === option && styles.groupingChipLabelActive]}>
            {option === "day" ? "Daily" : "Monthly"}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

function ActionBarButton({ label, onPress, danger }: { label: string; onPress: () => void; danger?: boolean }) {
  return (
    <Pressable style={styles.actionBarButton} onPress={onPress} accessibilityRole="button" accessibilityLabel={label}>
      <Text style={[styles.actionBarLabel, danger && styles.dangerLabel]}>{label}</Text>
    </Pressable>
  );
}

function SignInScreen({ onSignedIn }: { onSignedIn: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!email.trim() || !password) {
      setError("Enter the email and password for your vault account.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await signIn(email, password);
      onSignedIn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={styles.center}>
      <StatusBar style="dark" />
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.cardWrap}>
        <View style={styles.card}>
          <Text style={styles.title}>Photo Vault</Text>
          <Text style={styles.muted}>Private library. Sign in with the account created for you.</Text>
          <Text style={styles.label}>Email</Text>
          <TextInput
            style={styles.input}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="username"
            textContentType="username"
            keyboardType="email-address"
            returnKeyType="next"
            value={email}
            onChangeText={setEmail}
          />
          <Text style={styles.label}>Password</Text>
          <TextInput
            style={styles.input}
            secureTextEntry
            autoComplete="password"
            textContentType="password"
            returnKeyType="go"
            value={password}
            onChangeText={setPassword}
            onSubmitEditing={submit}
          />
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <Pressable style={styles.primary} onPress={submit} disabled={busy}>
            <Text style={styles.primaryLabel}>{busy ? "Signing in…" : "Sign in"}</Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function TimelineScreen({
  active,
  selecting,
  selected,
  libraryTick,
  queue,
  grouping,
  onGroupingChange,
  onOpen,
  onSignOut,
  onEnterSelect,
  onCancelSelect,
  onToggle,
  onOpenSearch,
  onOpenFavorites,
}: {
  active: boolean;
  selecting: boolean;
  selected: Set<string>;
  libraryTick: number;
  queue: UploadItem[];
  grouping: TimelineGrouping;
  onGroupingChange: (value: TimelineGrouping) => void;
  onOpen: (id: string) => void;
  onSignOut: () => void;
  onEnterSelect: (id?: string) => void;
  onCancelSelect: () => void;
  onToggle: (id: string) => void;
  onOpenSearch: () => void;
  onOpenFavorites: () => void;
}) {
  const [items, setItems] = useState<AssetView[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [type, setType] = useState("");
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [gridWidth, setGridWidth] = useState(0);
  const [expandedDays, setExpandedDays] = useState<Set<string>>(new Set());
  const [accountOpen, setAccountOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [storageUsed, setStorageUsed] = useState<number | null>(null);

  const loadedCount = useRef(0);
  const loadSeq = useRef(0);

  // A reset refetches every page already on screen, so the list never shrinks under the reader.
  async function load(reset = true) {
    const seq = ++loadSeq.current;
    const target = reset ? loadedCount.current : 0;
    let next: AssetView[] = reset ? [] : items;
    let nextCursor = reset ? null : cursor;
    do {
      const params = new URLSearchParams({ sort: "captured", order: "desc" });
      if (type) params.set("type", type);
      if (nextCursor) params.set("cursor", nextCursor);
      const page = await api.listAssets(params);
      if (seq !== loadSeq.current) return;
      const known = new Set(next.map((item) => item.id));
      next = [...next, ...page.items.filter((item) => !known.has(item.id))];
      nextCursor = page.cursor;
    } while (nextCursor && next.length < target);
    loadedCount.current = next.length;
    setItems(next);
    setCursor(nextCursor);
    setError("");
  }

  useEffect(() => {
    loadedCount.current = 0;
  }, [type]);

  useEffect(() => {
    if (!active) return;
    load(true).catch((err) => setError(err instanceof Error ? err.message : "Could not load timeline"));
    const timer = setInterval(() => {
      load(true).catch(() => undefined);
    }, 8000);
    return () => clearInterval(timer);
  }, [active, type, libraryTick]);

  const syncing = items.some((item) => item.status === "processing");
  const visibleItems = useMemo(
    () => items.filter((item) => item.status !== "processing"),
    [items],
  );

  const groups = useMemo(() => groupByCapture(visibleItems, grouping), [visibleItems, grouping]);

  useEffect(() => {
    setExpandedDays(new Set());
  }, [grouping]);

  const uploadingCount = queue.filter((item) => item.state === "waiting" || item.state === "uploading").length
    + items.filter((item) => item.status === "processing").length;
  const backupError = queue.some((item) => item.state === "failed")
    || items.some((item) => item.status === "needs_attention" || item.backupStatus === "unavailable");
  const backupState = backupError ? "error" : uploadingCount ? "uploading" : "ok";
  const backupLabel = backupState === "error"
    ? "Backup error"
    : backupState === "uploading"
      ? `Uploading ${uploadingCount}`
      : "All backed up";

  async function openAccount() {
    setAccountOpen(true);
    try {
      const live = await loadAllLiveAssets();
      setStorageUsed(live.reduce((sum, item) => sum + (item.byteSize || 0), 0));
    } catch {
      setStorageUsed(items.reduce((sum, item) => sum + (item.byteSize || 0), 0));
    }
  }

  return (
    <View style={styles.home}>
      <ScrollView
        contentContainerStyle={styles.homePage}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => {
          setRefreshing(true);
          load(true).catch((err) => setError(err instanceof Error ? err.message : "Could not load timeline")).finally(() => setRefreshing(false));
        }} />}
      >
        <View style={styles.headerRow}>
          {selecting ? (
            <>
              <Text style={styles.homeTitle}>{selected.size} selected</Text>
              <Pressable style={styles.headerTextButton} onPress={onCancelSelect} accessibilityRole="button" accessibilityLabel="Cancel selection">
                <Text style={styles.headerTextButtonLabel}>Cancel</Text>
              </Pressable>
            </>
          ) : (
            <>
              <Text style={styles.homeTitle}>Timeline</Text>
              <View style={styles.headerActions}>
                <Pressable
                  style={styles.iconButton}
                  onPress={onOpenSearch}
                  accessibilityRole="button"
                  accessibilityLabel="Search"
                >
                  <SearchIcon active />
                </Pressable>
                <Pressable
                  style={styles.profileButton}
                  onPress={() => openAccount().catch(() => setAccountOpen(true))}
                  accessibilityRole="button"
                  accessibilityLabel="Account"
                >
                  <ProfileIcon />
                </Pressable>
              </View>
            </>
          )}
        </View>
        <View style={styles.segmentTrack}>
          {["", "photo", "video"].map((value) => (
            <Pressable
              key={value || "all"}
              style={[styles.segment, type === value && styles.segmentActive]}
              onPress={() => setType(value)}
              accessibilityRole="button"
              accessibilityLabel={value === "" ? "All" : value === "photo" ? "Photos" : "Videos"}
            >
              <Text style={[styles.segmentLabel, type === value && styles.segmentLabelActive]}>
                {value === "" ? "All" : value === "photo" ? "Photos" : "Videos"}
              </Text>
            </Pressable>
          ))}
        </View>
        <View style={styles.groupingRow}>
          <GroupingToggle value={grouping} onChange={onGroupingChange} />
        </View>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        {syncing ? (
          <View style={styles.syncNotice} accessibilityRole="text" accessibilityLiveRegion="polite">
            <ActivityIndicator color={colors.copper} size="small" />
            <Text style={styles.syncNoticeLabel}>Syncing images</Text>
          </View>
        ) : null}
        <View onLayout={(event) => { if (event.nativeEvent.layout.width > 0) setGridWidth(event.nativeEvent.layout.width); }}>
          {groups.map(([key, group]) => (
            <View key={key} style={styles.dayBlock}>
              <View style={styles.dayHeader}>
                <Text style={styles.dayTitle}>{groupTitle(group[0].capturedAt, grouping, key)}</Text>
                <Text style={styles.dayCount}>{countLabel(group, type)}</Text>
              </View>
              <DayMosaic
                items={group}
                width={gridWidth}
                expanded={expandedDays.has(key)}
                selecting={selecting}
                selected={selected}
                onOpen={onOpen}
                onToggle={onToggle}
                onEnterSelect={onEnterSelect}
                onExpand={() => setExpandedDays((current) => new Set(current).add(key))}
              />
            </View>
          ))}
        </View>
        {cursor ? (
          <Pressable style={styles.secondary} onPress={() => load(false).catch((err) => setError(err instanceof Error ? err.message : "Could not load timeline"))}>
            <Text style={styles.secondaryLabel}>Load more</Text>
          </Pressable>
        ) : null}
        {!visibleItems.length && !syncing && !error ? (
          <Text style={styles.emptyCopy}>
            No photos or videos yet. Tap + to upload from this phone.
          </Text>
        ) : null}
      </ScrollView>
      <Modal visible={accountOpen} transparent animationType="fade" onRequestClose={() => setAccountOpen(false)}>
        <Pressable style={styles.modalScrim} onPress={() => setAccountOpen(false)} accessible={false}>
          <Pressable style={styles.profileCard} onPress={() => undefined} accessible={false}>
            <Text style={styles.profileTitle}>Account</Text>
            <Text style={styles.profileCopy}>
              Storage used · {storageUsed == null ? "Calculating…" : formatBytes(storageUsed)}
            </Text>
            <Pressable
              style={styles.menuRow}
              onPress={() => {
                setAccountOpen(false);
                onEnterSelect();
              }}
              accessibilityRole="button"
              accessibilityLabel="Select"
            >
              <Text style={styles.menuRowLabel}>Select</Text>
            </Pressable>
            <Pressable
              style={styles.menuRow}
              onPress={() => {
                setAccountOpen(false);
                onOpenFavorites();
              }}
              accessibilityRole="button"
              accessibilityLabel="Favorites"
            >
              <Text style={styles.menuRowLabel}>Favorites</Text>
            </Pressable>
            <Pressable
              style={styles.menuRow}
              onPress={() => {
                setAccountOpen(false);
                setQueueOpen(true);
              }}
              accessibilityRole="button"
              accessibilityLabel={backupLabel}
            >
              <Text style={styles.menuRowLabel}>{backupLabel}</Text>
            </Pressable>
            <Pressable
              style={styles.menuRow}
              onPress={() => {
                setAccountOpen(false);
                setSettingsOpen(true);
              }}
              accessibilityRole="button"
              accessibilityLabel="Settings"
            >
              <Text style={styles.menuRowLabel}>Settings</Text>
            </Pressable>
            <Pressable
              style={styles.profileSignOut}
              onPress={() => {
                setAccountOpen(false);
                onSignOut();
              }}
              accessibilityRole="button"
              accessibilityLabel="Sign out"
            >
              <Text style={styles.profileSignOutLabel}>Sign out</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
      <Modal visible={settingsOpen} transparent animationType="fade" onRequestClose={() => setSettingsOpen(false)}>
        <Pressable style={styles.modalScrim} onPress={() => setSettingsOpen(false)}>
          <Pressable style={styles.profileCard} onPress={() => undefined}>
            <Text style={styles.profileTitle}>Settings</Text>
            <Text style={styles.profileCopy}>Photo Vault keeps originals in your private library. Deleted items move to Trash on the web app and can be restored there.</Text>
            <Pressable style={styles.profileSignOut} onPress={() => setSettingsOpen(false)} accessibilityRole="button" accessibilityLabel="Done">
              <Text style={styles.profileSignOutLabel}>Done</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
      <Modal visible={queueOpen} transparent animationType="fade" onRequestClose={() => setQueueOpen(false)}>
        <Pressable style={styles.modalScrim} onPress={() => setQueueOpen(false)}>
          <Pressable style={styles.profileCard} onPress={() => undefined}>
            <Text style={styles.profileTitle}>Upload queue</Text>
            <Text style={styles.profileCopy}>{backupLabel}</Text>
            {queue.length ? queue.map((item) => (
              <Text key={item.id} style={styles.profileCopy}>
                {item.name} · {item.state}{item.state === "uploading" ? ` ${item.percent}%` : ""}{item.error ? ` · ${item.error}` : ""}
              </Text>
            )) : <Text style={styles.profileCopy}>No uploads in this session.</Text>}
            {items.filter((item) => item.status === "processing").map((item) => (
              <Text key={item.id} style={styles.profileCopy}>{item.fileName} · processing</Text>
            ))}
            <Pressable style={styles.profileSignOut} onPress={() => setQueueOpen(false)} accessibilityRole="button" accessibilityLabel="Close upload queue">
              <Text style={styles.profileSignOutLabel}>Close</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

function AlbumsScreen({ libraryTick, onOpen }: { libraryTick: number; onOpen: (id: string) => void }) {
  const [folders, setFolders] = useState<Folder[]>([]);
  const [active, setActive] = useState<Folder | null>(null);
  const [items, setItems] = useState<AssetView[]>([]);
  const [error, setError] = useState("");
  const [gridWidth, setGridWidth] = useState(0);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");

  async function loadFolders() {
    try {
      const result = await api.listFolders();
      setFolders(result.folders.filter((folder) => folder.id !== "UNFILED"));
      setError("");
    } catch (err) {
      setFolders([]);
      setError(err instanceof Error ? err.message : "Albums are unavailable until the vault API is updated.");
    }
  }

  async function openFolder(folder: Folder) {
    setActive(folder);
    const params = new URLSearchParams({ sort: "captured", order: "desc", folderId: folder.id });
    const page = await api.listAssets(params);
    setItems(page.items);
  }

  useEffect(() => {
    loadFolders().catch(() => undefined);
  }, [libraryTick]);

  async function createAlbum() {
    if (!name.trim()) return;
    await api.createFolder(name.trim());
    setName("");
    setCreating(false);
    await loadFolders();
  }

  if (active) {
    return (
      <View style={styles.home}>
        <ScrollView contentContainerStyle={styles.homePage}>
          <Pressable style={styles.headerTextButton} onPress={() => setActive(null)} accessibilityRole="button" accessibilityLabel="Back to albums">
            <Text style={styles.headerTextButtonLabel}>Albums</Text>
          </Pressable>
          <Text style={styles.homeTitle}>{active.name}</Text>
          <View onLayout={(event) => { if (event.nativeEvent.layout.width > 0) setGridWidth(event.nativeEvent.layout.width); }}>
            <DayGrid
              items={items}
              width={gridWidth}
              selecting={false}
              selected={new Set()}
              onOpen={onOpen}
              onToggle={() => undefined}
              onEnterSelect={() => undefined}
            />
          </View>
          {!items.length ? <Text style={styles.emptyCopy}>No photos or videos in this album yet.</Text> : null}
        </ScrollView>
      </View>
    );
  }

  return (
    <View style={styles.home}>
      <ScrollView contentContainerStyle={styles.homePage}>
        <View style={styles.headerRow}>
          <Text style={styles.homeTitle}>Albums</Text>
          <Pressable style={styles.headerTextButton} onPress={() => setCreating(true)} accessibilityRole="button" accessibilityLabel="New album">
            <Text style={styles.headerTextButtonLabel}>New</Text>
          </Pressable>
        </View>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        {folders.map((folder) => (
          <Pressable key={folder.id} style={styles.albumRow} onPress={() => openFolder(folder).catch((err) => setError(err instanceof Error ? err.message : "Could not open album"))} accessibilityRole="button" accessibilityLabel={folder.name}>
            <Text style={styles.albumRowLabel}>{folder.name}</Text>
          </Pressable>
        ))}
        {!folders.length && !error ? <Text style={styles.emptyCopy}>No albums yet. Create one, then add photos from Timeline.</Text> : null}
      </ScrollView>
      <Modal visible={creating} transparent animationType="fade" onRequestClose={() => setCreating(false)}>
        <Pressable style={styles.modalScrim} onPress={() => setCreating(false)}>
          <Pressable style={styles.profileCard} onPress={() => undefined}>
            <Text style={styles.profileTitle}>New album</Text>
            <TextInput style={styles.input} value={name} onChangeText={setName} placeholder="Album name" placeholderTextColor={colors.navySoft} />
            <Pressable style={styles.profileSignOut} onPress={() => createAlbum().catch((err) => setError(err instanceof Error ? err.message : "Could not create album"))}>
              <Text style={styles.profileSignOutLabel}>Create</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

function SearchScreen({ libraryTick, onOpen }: { libraryTick: number; onOpen: (id: string) => void }) {
  const [items, setItems] = useState<AssetView[]>([]);
  const [query, setQuery] = useState("");
  const [gridWidth, setGridWidth] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    loadAllLiveAssets().then(setItems).catch((err) => setError(err instanceof Error ? err.message : "Could not search"));
  }, [libraryTick]);

  const visible = useMemo(() => items.filter((item) => matchesQuery(item, query)), [items, query]);

  return (
    <View style={styles.home}>
      <ScrollView contentContainerStyle={styles.homePage} keyboardShouldPersistTaps="handled">
        <Text style={styles.homeTitle}>Search</Text>
        <TextInput
          style={styles.searchField}
          placeholder="Search by name, date, or label"
          placeholderTextColor={colors.navySoft}
          value={query}
          onChangeText={setQuery}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
        />
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <View onLayout={(event) => setGridWidth(event.nativeEvent.layout.width)} style={{ marginTop: 16 }}>
          <DayGrid
            items={visible}
            width={gridWidth}
            selecting={false}
            selected={new Set()}
            onOpen={onOpen}
            onToggle={() => undefined}
            onEnterSelect={() => undefined}
          />
        </View>
        {!visible.length && !error ? <Text style={styles.emptyCopy}>{query.trim() ? "No matching photos or videos." : "Search your library by person, filename, or date."}</Text> : null}
      </ScrollView>
    </View>
  );
}

function PeopleScreen({
  libraryTick,
  onOpen,
  onChanged,
  onNotice,
}: {
  libraryTick: number;
  onOpen: (id: string) => void;
  onChanged: () => void;
  onNotice: (message: string) => void;
}) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [assets, setAssets] = useState<AssetView[]>([]);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [gridWidth, setGridWidth] = useState(0);
  const [personId, setPersonId] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [naming, setNaming] = useState<NameTarget | null>(null);
  const latestLoad = useRef(0);

  async function load() {
    const run = ++latestLoad.current;
    try {
      const [result, all] = await Promise.all([api.listPeople(), loadAllLiveAssets()]);
      // Saving several names quickly overlaps loads; only the newest one is right.
      if (run !== latestLoad.current) return;
      setPeople(result.people);
      setAssets(all);
      setError("");
    } catch (err) {
      if (run === latestLoad.current) setError(err instanceof Error ? err.message : "Could not load people");
    }
  }

  useEffect(() => {
    load();
  }, [libraryTick]);

  const groups = useMemo(() => groupPeople(people ?? [], assets), [people, assets]);
  const active = groups.find((group) => group.id === personId) ?? null;

  function stopSelecting() {
    setSelecting(false);
    setSelected(new Set());
  }

  function showPerson(id: string | null) {
    stopSelecting();
    setPersonId(id);
  }

  function assignSelected() {
    if (!active) return;
    const chosen = active.assets.filter((asset) => selected.has(asset.id));
    const faces = chosen.flatMap((asset) => (asset.faces ?? []).filter((face) => face.personId === active.id));
    if (!faces.length) return;
    setNaming({ asset: chosen[0], face: faces[0], moveFaceIds: faces.map((face) => face.id), photoCount: chosen.length });
  }

  const sheet = naming ? (
    <NameSheet
      target={naming}
      onClose={() => setNaming(null)}
      onChanged={onChanged}
      onSaved={(person) => {
        const movedAll = !naming.moveFaceIds || naming.photoCount === active?.assets.length;
        setNaming(null);
        stopSelecting();
        // Combining groups, or moving everything out, retires the old one. Follow the photos.
        if (personId && movedAll) setPersonId(person.id);
        onNotice(person.name ? `Saved as ${person.name}` : naming.moveFaceIds ? "Moved to a new unnamed person" : "Name removed");
      }}
    />
  ) : null;

  const refreshControl = (
    <RefreshControl refreshing={refreshing} onRefresh={() => {
      setRefreshing(true);
      load().finally(() => setRefreshing(false));
    }} />
  );

  if (personId) {
    return (
      <View style={styles.home}>
        <ScrollView key="person" contentContainerStyle={styles.homePage} refreshControl={refreshControl}>
          <View style={styles.headerRow}>
            <Pressable style={styles.backButton} onPress={() => showPerson(null)} accessibilityRole="button" accessibilityLabel="Back to people">
              <Text style={styles.headerTextButtonLabel}>‹ People</Text>
            </Pressable>
            {active ? (
              <Pressable style={styles.headerTextButton} onPress={() => (selecting ? stopSelecting() : setSelecting(true))} accessibilityRole="button" accessibilityLabel={selecting ? "Cancel selection" : "Select photos"}>
                <Text style={styles.headerTextButtonLabel}>{selecting ? "Cancel" : "Select"}</Text>
              </Pressable>
            ) : null}
          </View>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          {active ? (
            <View style={styles.personHeader}>
              <FaceCrop key={active.cover.face.id} asset={active.cover.asset} face={active.cover.face} size={72} />
              <View style={styles.personHeading}>
                <Text style={styles.personTitle} numberOfLines={2}>{active.name || "Unnamed"}</Text>
                <Text style={styles.dayCount}>{active.assets.length} {active.assets.length === 1 ? "item" : "items"}</Text>
              </View>
              <Pressable style={styles.secondary} onPress={() => setNaming(active.cover)} accessibilityRole="button" accessibilityLabel={active.name ? "Edit name" : "Add name"}>
                <Text style={styles.secondaryLabel}>{active.name ? "Edit name" : "Add name"}</Text>
              </Pressable>
            </View>
          ) : people ? <Text style={styles.emptyCopy}>No photos of this person are in your library.</Text> : null}
          {selecting ? <Text style={styles.selectHint}>Select photos that belong to someone else.</Text> : null}
          <View onLayout={(event) => { if (event.nativeEvent.layout.width > 0) setGridWidth(event.nativeEvent.layout.width); }}>
            <DayGrid
              items={active?.assets ?? []}
              width={gridWidth}
              selecting={selecting}
              selected={selected}
              onOpen={onOpen}
              onToggle={(id) => setSelected((current) => {
                const next = new Set(current);
                if (!next.delete(id)) next.add(id);
                return next;
              })}
              onEnterSelect={(id) => {
                hapticSelect();
                setSelecting(true);
                setSelected((current) => new Set(current).add(id));
              }}
            />
          </View>
        </ScrollView>
        {selecting ? (
          <View style={styles.assignBar}>
            <Pressable
              style={[styles.profileSignOut, !selected.size && styles.assignIdle]}
              disabled={!selected.size}
              onPress={assignSelected}
              accessibilityRole="button"
              accessibilityLabel="Assign to a person"
            >
              <Text style={styles.profileSignOutLabel}>{selected.size ? `Assign ${selected.size} to a person` : "Assign to a person"}</Text>
            </Pressable>
          </View>
        ) : null}
        {sheet}
      </View>
    );
  }

  return (
    <View style={styles.home}>
      <ScrollView key="people" contentContainerStyle={styles.homePage} refreshControl={refreshControl}>
        <Text style={styles.homeTitle}>People</Text>
        <Text style={styles.uploadSubtitle}>Faces found by the AI scan. Name someone once and you can search for them, including in photos you add later.</Text>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        {!people && !error ? <ActivityIndicator style={styles.peopleLoading} color={colors.navy} /> : null}
        <View style={styles.peopleGrid}>
          {groups.map((group) => (
            <View key={group.id} style={styles.personCard}>
              <Pressable onPress={() => showPerson(group.id)} accessibilityRole="button" accessibilityLabel={`Photos of ${group.name || "unnamed person"}`}>
                <FaceCrop key={group.cover.face.id} asset={group.cover.asset} face={group.cover.face} size={96} />
              </Pressable>
              <Pressable
                style={styles.personName}
                onPress={() => (group.name ? showPerson(group.id) : setNaming(group.cover))}
                accessibilityRole="button"
                accessibilityLabel={group.name || "Add name"}
              >
                <Text style={group.name ? styles.personNameLabel : styles.personAddLabel} numberOfLines={1}>{group.name || "Add name"}</Text>
                <Text style={styles.dayCount}>{group.assets.length} {group.assets.length === 1 ? "item" : "items"}</Text>
              </Pressable>
            </View>
          ))}
        </View>
        {people && !groups.length && !error ? <Text style={styles.emptyCopy}>No faces found yet. They appear here after photos are scanned.</Text> : null}
      </ScrollView>
      {sheet}
    </View>
  );
}

function FavoritesScreen({
  onBack,
  libraryTick,
  grouping,
  onGroupingChange,
  onOpen,
}: {
  onBack: () => void;
  libraryTick: number;
  grouping: TimelineGrouping;
  onGroupingChange: (value: TimelineGrouping) => void;
  onOpen: (id: string) => void;
}) {
  const [items, setItems] = useState<AssetView[]>([]);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [gridWidth, setGridWidth] = useState(0);
  const [expandedDays, setExpandedDays] = useState<Set<string>>(new Set());

  async function load() {
    const favorites = await loadFavoriteAssets();
    setItems(favorites);
    setError("");
  }

  useEffect(() => {
    load().catch((err) => setError(err instanceof Error ? err.message : "Could not load favorites"));
  }, [libraryTick]);

  const groups = useMemo(() => groupByCapture(items, grouping), [items, grouping]);

  useEffect(() => {
    setExpandedDays(new Set());
  }, [grouping]);

  return (
    <View style={styles.home}>
      <ScrollView
        contentContainerStyle={styles.homePage}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => {
          setRefreshing(true);
          load().catch((err) => setError(err instanceof Error ? err.message : "Could not load favorites")).finally(() => setRefreshing(false));
        }} />}
      >
        <Pressable style={styles.backButton} onPress={onBack} accessibilityRole="button" accessibilityLabel="Back to timeline">
          <Text style={styles.headerTextButtonLabel}>‹ Timeline</Text>
        </Pressable>
        <Text style={styles.homeTitle}>Favorites</Text>
        <GroupingToggle value={grouping} onChange={onGroupingChange} />
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <View onLayout={(event) => { if (event.nativeEvent.layout.width > 0) setGridWidth(event.nativeEvent.layout.width); }}>
          {groups.map(([key, group]) => (
            <View key={key} style={styles.dayBlock}>
              <View style={styles.dayHeader}>
                <Text style={styles.dayTitle}>{groupTitle(group[0].capturedAt, grouping, key)}</Text>
                <Text style={styles.dayCount}>{countLabel(group, "")}</Text>
              </View>
              <DayMosaic
                items={group}
                width={gridWidth}
                expanded={expandedDays.has(key)}
                selecting={false}
                selected={new Set()}
                onOpen={onOpen}
                onToggle={() => undefined}
                onEnterSelect={() => undefined}
                onExpand={() => setExpandedDays((current) => new Set(current).add(key))}
              />
            </View>
          ))}
        </View>
        {!items.length && !error ? (
          <Text style={styles.emptyCopy}>No favorites yet. Favorite a photo or video from the viewer or select mode.</Text>
        ) : null}
      </ScrollView>
    </View>
  );
}

function AlbumPicker({ ids, onClose, onAdded }: { ids: string[]; onClose: () => void; onAdded: () => void }) {
  const [folders, setFolders] = useState<Folder[]>([]);
  const [error, setError] = useState("");
  const [name, setName] = useState("");

  useEffect(() => {
    api.listFolders()
      .then((result) => setFolders(result.folders.filter((folder) => folder.id !== "UNFILED")))
      .catch((err) => setError(err instanceof Error ? err.message : "Albums are unavailable until the vault API is updated."));
  }, []);

  async function addTo(folderId: string) {
    for (const id of ids) await api.setFolder(id, folderId);
    onAdded();
  }

  async function createAndAdd() {
    if (!name.trim()) return;
    const created = await api.createFolder(name.trim());
    await addTo(created.folder.id);
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.modalScrim} onPress={onClose}>
        <Pressable style={styles.profileCard} onPress={() => undefined}>
          <Text style={styles.profileTitle}>Add to album</Text>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          {folders.map((folder) => (
            <Pressable key={folder.id} style={styles.menuRow} onPress={() => addTo(folder.id).catch((err) => setError(err instanceof Error ? err.message : "Could not add to album"))} accessibilityRole="button" accessibilityLabel={folder.name}>
              <Text style={styles.menuRowLabel}>{folder.name}</Text>
            </Pressable>
          ))}
          {!folders.length && !error ? <Text style={styles.profileCopy}>No albums yet. Create one below.</Text> : null}
          <TextInput style={styles.input} value={name} onChangeText={setName} placeholder="New album name" placeholderTextColor={colors.navySoft} />
          <Pressable style={styles.secondary} onPress={() => createAndAdd().catch((err) => setError(err instanceof Error ? err.message : "Could not create album"))}>
            <Text style={styles.secondaryLabel}>Create and add</Text>
          </Pressable>
          <Pressable style={styles.profileSignOut} onPress={onClose} accessibilityRole="button" accessibilityLabel="Cancel add to album">
            <Text style={styles.profileSignOutLabel}>Cancel</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const UPLOAD_COLUMNS = 3;
const UPLOAD_GAP = 10;

type UploadGridItem = DeviceAsset | { id: string; empty: true };

function isEmptyUploadTile(item: UploadGridItem): item is { id: string; empty: true } {
  return "empty" in item;
}

const UploadTile = memo(function UploadTile({
  item,
  selected,
  size,
  onPress,
  uploaded,
  uploadState,
  uploadPercent = 0,
}: {
  item: DeviceAsset;
  selected: boolean;
  size: number;
  onPress: (id: string) => void;
  uploaded: boolean;
  uploadState?: UploadState;
  uploadPercent?: number;
}) {
  return (
    <Pressable
      style={[styles.gridTile, { width: size, height: size }, selected && styles.gridTileSelected]}
      onPress={() => onPress(item.id)}
      disabled={uploaded}
      accessibilityRole="button"
      accessibilityState={{ selected, disabled: uploaded }}
      accessibilityLabel={`${item.filename || "Photo"}${uploaded ? ", already uploaded" : ""}`}
    >
      {/* The system photo library supplies a tile-sized still, for videos too. */}
      <ExpoImage source={item.uri} recyclingKey={item.id} style={styles.tileImage} contentFit="cover" cachePolicy="memory-disk" />
      {uploaded ? <View style={styles.tileUploadedShade} /> : null}
      {uploadState === "waiting" || uploadState === "uploading" ? (
        <View style={styles.tileUploadOverlay} accessibilityLabel="Uploading">
          <ActivityIndicator color={colors.white} size="small" />
          <View style={styles.tileProgressTrack}>
            <View style={[styles.tileProgressFill, { width: `${Math.max(uploadPercent, 6)}%` }]} />
          </View>
        </View>
      ) : null}
      {uploaded || uploadState === "saved" || uploadState === "duplicate" ? (
        <View style={styles.tileDoneMark} accessibilityLabel={uploadState === "saved" ? "Uploaded" : "Already uploaded"}>
          <Text style={styles.tileDoneLabel}>✓</Text>
        </View>
      ) : null}
      {uploadState === "failed" ? (
        <View style={styles.tileFailMark} accessibilityLabel="Upload failed">
          <Text style={styles.tileFailLabel}>!</Text>
        </View>
      ) : null}
      {uploaded ? null : (
        <View style={[styles.selectDot, selected && styles.selectDotOn]}>
          {selected ? <Text style={styles.selectDotLabel}>✓</Text> : null}
        </View>
      )}
      {item.mediaType === "video" ? <Text style={styles.badge}>{durationLabel(item.duration)}</Text> : null}
    </Pressable>
  );
});

function UploadScreen({ active, queue, setQueue }: { active: boolean; queue: UploadItem[]; setQueue: (update: UploadItem[] | ((current: UploadItem[]) => UploadItem[])) => void }) {
  const [allowed, setAllowed] = useState(false);
  const [assets, setAssets] = useState<DeviceAsset[]>([]);
  const [libraryTotal, setLibraryTotal] = useState<number | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [listWidth, setListWidth] = useState(0);
  const [notice, setNotice] = useState("Photos and videos on this phone, including items saved from Google Photos.");
  const [batchIds, setBatchIds] = useState<string[]>([]);
  const [uploadPhase, setUploadPhase] = useState<"idle" | "uploading" | "done" | "failed">("idle");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const loadingRef = useRef(false);
  const [uploadedIds, setUploadedIds] = useState<Set<string>>(new Set());
  const [hideUploaded, setHideUploaded] = useState(true);
  const isUploadedRef = useRef<ReturnType<typeof uploadedMatcher>>(() => false);
  const justUploadedRef = useRef<Set<string>>(new Set());
  const loadedRef = useRef<{ total: number; newestId?: string } | null>(null);
  const tileSize = listWidth > 0 ? (listWidth - UPLOAD_GAP * (UPLOAD_COLUMNS - 1)) / UPLOAD_COLUMNS : 0;
  const tileOuter = tileSize > 0 ? tileSize + UPLOAD_GAP : 0;
  const uploading = uploadPhase === "uploading";
  const batchIdSet = useMemo(() => new Set(batchIds), [batchIds]);
  const uploadById = useMemo(() => {
    const map = new Map<string, UploadItem>();
    if (uploadPhase === "idle") return map;
    for (const item of queue) {
      if (batchIdSet.has(item.id)) map.set(item.id, item);
    }
    return map;
  }, [batchIdSet, queue, uploadPhase]);
  const batchProgress = useMemo(() => {
    if (!batchIds.length) return 0;
    let total = 0;
    for (const id of batchIds) {
      const item = uploadById.get(id);
      if (!item) continue;
      if (item.state === "saved" || item.state === "duplicate") total += 100;
      else total += Math.max(0, Math.min(100, item.percent));
    }
    return Math.round(total / batchIds.length);
  }, [batchIds, uploadById]);
  const batchCounts = useMemo(() => {
    let saved = 0;
    let duplicate = 0;
    let failed = 0;
    for (const id of batchIds) {
      const item = uploadById.get(id);
      if (item?.state === "saved") saved += 1;
      else if (item?.state === "duplicate") duplicate += 1;
      else if (item?.state === "failed") failed += 1;
    }
    return { saved, duplicate, failed };
  }, [batchIds, uploadById]);
  const batchItemsInTrash = batchIds.some((id) => uploadById.get(id)?.error?.includes("Trash"));
  const statusLabel = uploadPhase === "uploading"
    ? "Uploading"
    : uploadPhase === "failed"
      ? (batchCounts.saved || batchCounts.duplicate ? "Some uploads failed" : "Upload failed")
      : batchCounts.duplicate && !batchCounts.saved
        ? (batchItemsInTrash ? "Already in Trash" : "Already uploaded")
        : batchCounts.duplicate
          ? `Uploaded ${batchCounts.saved}, skipped ${batchCounts.duplicate} already uploaded`
          : "Uploaded";
  const selectionTitle = selected.size ? `${selected.size} selected` : "Choose what to add";
  const libraryLabel = libraryTotal === null
    ? "Loading your library"
    : `${libraryTotal.toLocaleString()} ${libraryTotal === 1 ? "item" : "items"} on this phone${uploadedIds.size ? ` · ${uploadedIds.size.toLocaleString()} already uploaded` : ""}`;
  const uploadLabel = uploading
    ? "Uploading"
    : selected.size === 0
      ? "Upload items"
      : selected.size === 1
        ? "Upload 1 item"
        : `Upload ${selected.size} items`;

  // Loads the whole library once. Later refreshes keep the grid in place until the new list is ready.
  const refresh = useCallback(async () => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    const firstLoad = !loadedRef.current;
    setLoading(true);
    try {
      const granted = await requestLibraryAccess();
      setAllowed(granted);
      if (!granted) {
        loadedRef.current = null;
        setAssets([]);
        setSelected(new Set());
        setNotice("Photo library access is off. Enable it in Settings to upload from this phone.");
        return;
      }
      setNotice("Photos and videos on this phone, including items saved from Google Photos.");
      try {
        const [mine, library] = await Promise.all([getDeviceId().then(api.deviceUploads), loadAllLiveAssets()]);
        isUploadedRef.current = uploadedMatcher(mine.uploads, library);
      } catch {
        // Keep the last list. The vault still refuses repeats when they are sent.
        setNotice("Could not check which items are already uploaded. Repeats will be skipped.");
      }
      let next: DeviceAsset[] = [];
      const uploaded = new Set<string>();
      let after: string | undefined;
      let newestId: string | undefined;
      let hasNext = true;
      let total = 0;
      while (hasNext) {
        const page = await loadDeviceLibrary(after, after ? 500 : 90);
        newestId ??= page.assets[0]?.id;
        next = [...next, ...page.assets];
        for (const asset of page.assets) if (isUploadedRef.current(asset)) uploaded.add(asset.id);
        total = page.totalCount;
        hasNext = page.hasNextPage && page.assets.length > 0;
        after = page.endCursor;
        if (firstLoad) {
          setAssets(next);
          setUploadedIds(new Set(uploaded));
          setLibraryTotal(total);
        }
      }
      const available = new Set(next.filter((asset) => !uploaded.has(asset.id)).map((asset) => asset.id));
      setAssets(next);
      setUploadedIds(uploaded);
      setLibraryTotal(total);
      setSelected((current) => new Set([...current].filter((id) => available.has(id))));
      loadedRef.current = { total, newestId };
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }, []);

  const reload = useCallback(() => {
    refresh().catch((err) => setNotice(err instanceof Error ? err.message : "Could not read the photo library"));
  }, [refresh]);

  // Coming back to this tab only reloads when the phone's library has changed.
  useEffect(() => {
    if (!active) return;
    const loaded = loadedRef.current;
    if (!loaded) {
      reload();
      return;
    }
    loadDeviceLibrary(undefined, 1)
      .then((page) => {
        if (page.totalCount !== loaded.total || page.assets[0]?.id !== loaded.newestId) reload();
      })
      .catch(() => undefined);
  }, [active, reload]);

  const markUploaded = useCallback(() => {
    const uploaded = justUploadedRef.current;
    justUploadedRef.current = new Set();
    if (uploaded.size) setUploadedIds((current) => new Set([...current, ...uploaded]));
  }, []);

  useEffect(() => {
    if (uploadPhase !== "done") return;
    const timer = setTimeout(() => {
      setUploadPhase("idle");
      setBatchIds([]);
      markUploaded();
    }, 1800);
    return () => clearTimeout(timer);
  }, [markUploaded, uploadPhase]);

  const toggle = useCallback((id: string) => {
    hapticSelect();
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  useEffect(() => {
    loadHideUploaded().then(setHideUploaded);
  }, []);

  function changeHideUploaded(hide: boolean) {
    setHideUploaded(hide);
    saveHideUploaded(hide);
  }

  const visible = useMemo(
    () => (hideUploaded ? assets.filter((asset) => !uploadedIds.has(asset.id)) : assets),
    [assets, hideUploaded, uploadedIds],
  );

  const gridItems = useMemo<UploadGridItem[]>(() => {
    if (!visible.length) return visible;
    const remainder = visible.length % UPLOAD_COLUMNS;
    if (!remainder) return visible;
    const padded: UploadGridItem[] = [...visible];
    for (let index = 0; index < UPLOAD_COLUMNS - remainder; index += 1) {
      padded.push({ id: `empty-${visible.length + index}`, empty: true });
    }
    return padded;
  }, [visible]);

  const renderItem = useCallback(({ item }: { item: UploadGridItem }) => {
    if (isEmptyUploadTile(item)) {
      return <View style={[styles.gridTileEmpty, { width: tileSize, height: tileSize }]} />;
    }
    const queued = uploadById.get(item.id);
    return (
      <UploadTile
        item={item}
        selected={selected.has(item.id)}
        size={tileSize}
        onPress={toggle}
        uploaded={uploadedIds.has(item.id)}
        uploadState={queued?.state}
        uploadPercent={queued?.percent}
      />
    );
  }, [selected, tileSize, toggle, uploadById, uploadedIds]);

  // With numColumns, FlatList passes a row index here, not an item index.
  const getItemLayout = useCallback((_: ArrayLike<UploadGridItem> | null | undefined, row: number) => ({
    length: tileOuter,
    offset: tileOuter * row,
    index: row,
  }), [tileOuter]);

  function dismissUploadStatus() {
    if (uploadPhase === "uploading") return;
    setUploadPhase("idle");
    setBatchIds([]);
    markUploaded();
  }

  function clearSelection() {
    if (uploading) return;
    hapticSelect();
    setSelected(new Set());
  }

  async function uploadSelected() {
    if (uploading || !selected.size) return;
    const chosen = assets.filter((asset) => selected.has(asset.id) && !uploadedIds.has(asset.id));
    const ids = chosen.map((asset) => asset.id);
    setBatchIds(ids);
    setUploadPhase("uploading");
    let failedCount = 0;
    try {
      for (const asset of chosen) {
        try {
          const local = await resolveLocalFile(asset);
          const item: UploadItem = {
            id: asset.id,
            name: local.fileName,
            uri: local.uri,
            type: local.contentType,
            size: 0,
            libraryName: asset.filename,
            takenAt: asset.creationTime,
            state: "waiting",
            percent: 0,
          };
          setQueue((current) => [item, ...current.filter((entry) => entry.id !== item.id)]);
          const result = await uploadLocalFile(item, (updated) => {
            setQueue((current) => [updated, ...current.filter((entry) => entry.id !== updated.id)]);
          });
          if (result.state === "failed") failedCount += 1;
          else justUploadedRef.current.add(asset.id);
        } catch (err) {
          failedCount += 1;
          const failed: UploadItem = {
            id: asset.id,
            name: asset.filename || "Photo",
            uri: asset.uri,
            type: "application/octet-stream",
            size: 0,
            state: "failed",
            percent: 0,
            error: err instanceof Error ? err.message : "Upload failed",
          };
          setQueue((current) => [failed, ...current.filter((entry) => entry.id !== failed.id)]);
        }
      }
      setSelected(new Set());
      setUploadPhase(failedCount ? "failed" : "done");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Upload failed");
      setUploadPhase("failed");
    }
  }

  return (
    <View style={[styles.pageFlex, styles.uploadPage]}>
      <View style={styles.headerRow}>
        <Text style={styles.homeTitle}>Upload</Text>
        <Pressable
          style={styles.iconButton}
          onPress={() => setSettingsOpen(true)}
          accessibilityRole="button"
          accessibilityLabel="Settings"
        >
          <GearIcon />
        </Pressable>
      </View>
      <Text style={styles.uploadSubtitle}>{notice}</Text>
      <View style={styles.uploadStatusRow}>
        <View style={styles.uploadStatusCopy}>
          <Text style={styles.uploadPendingCount}>{allowed || loading ? selectionTitle : "Photo access needed"}</Text>
          {allowed || loading ? <Text style={styles.uploadSelectedCount}>{libraryLabel}</Text> : null}
        </View>
        <View style={styles.uploadStatusActions}>
          {selected.size > 0 && !uploading ? (
            <Pressable onPress={clearSelection} accessibilityRole="button" accessibilityLabel="Clear selection">
              <Text style={styles.clearSelectionLabel}>Clear</Text>
            </Pressable>
          ) : null}
          <Pressable
            style={styles.iconButton}
            onPress={reload}
            accessibilityRole="button"
            accessibilityLabel={allowed ? "Refresh library" : "Allow photo access"}
          >
            <RefreshGlyph />
          </Pressable>
        </View>
      </View>
      {allowed ? (
        <View style={styles.hideUploadedRow}>
          <Text style={styles.hideUploadedLabel}>Hide already uploaded</Text>
          <Switch
            value={hideUploaded}
            style={styles.hideUploadedSwitch}
            onValueChange={changeHideUploaded}
            trackColor={{ false: colors.placeholder, true: colors.navy }}
            ios_backgroundColor={colors.placeholder}
            accessibilityLabel="Hide already uploaded"
          />
        </View>
      ) : null}
      {uploadPhase !== "idle" ? (
        <Pressable
          style={styles.uploadStatus}
          onPress={dismissUploadStatus}
          disabled={uploading}
          accessibilityRole={uploading ? "progressbar" : "button"}
          accessibilityLabel={statusLabel}
          accessibilityValue={{ min: 0, max: 100, now: uploadPhase === "done" ? 100 : batchProgress }}
        >
          {uploading ? (
            <ActivityIndicator color={colors.navy} />
          ) : uploadPhase === "done" ? (
            <View style={styles.uploadDoneMark}>
              <Text style={styles.uploadDoneLabel}>✓</Text>
            </View>
          ) : (
            <View style={styles.uploadFailMark}>
              <Text style={styles.uploadFailLabel}>!</Text>
            </View>
          )}
          <View style={styles.uploadStatusBody}>
            <Text style={[styles.uploadStatusLabel, uploadPhase === "failed" && styles.dangerLabel]}>{statusLabel}</Text>
            <View style={styles.uploadProgressTrack}>
              <View
                style={[
                  styles.uploadProgressFill,
                  { width: `${uploadPhase === "done" ? 100 : Math.max(batchProgress, uploading ? 4 : 0)}%` },
                  uploadPhase === "done" && styles.uploadProgressFillDone,
                  uploadPhase === "failed" && styles.uploadProgressFillFailed,
                ]}
              />
            </View>
          </View>
        </Pressable>
      ) : null}
      <View style={styles.libraryList} onLayout={(event) => { if (event.nativeEvent.layout.width > 0) setListWidth(event.nativeEvent.layout.width); }}>
        {!allowed && !loading ? (
          <View style={styles.libraryLoading}>
            <Pressable style={styles.primary} onPress={reload}>
              <Text style={styles.primaryLabel}>Allow photo access</Text>
            </Pressable>
          </View>
        ) : (loading && !assets.length) || tileSize === 0 ? (
          <View style={styles.libraryLoading}>
            <ActivityIndicator color={colors.navy} />
          </View>
        ) : (
          <FlatList
            data={gridItems}
            extraData={renderItem}
            keyExtractor={(item) => item.id}
            numColumns={UPLOAD_COLUMNS}
            columnWrapperStyle={styles.uploadRow}
            initialNumToRender={8}
            maxToRenderPerBatch={10}
            windowSize={15}
            getItemLayout={getItemLayout}
            ListEmptyComponent={<Text style={styles.emptyCopy}>{assets.length ? "Everything on this phone is already uploaded. Turn off “Hide already uploaded” to see it." : "No photos or videos on this phone."}</Text>}
            renderItem={renderItem}
          />
        )}
      </View>
      <Pressable
        style={[styles.uploadCta, (!selected.size || uploading) && styles.uploadCtaDisabled]}
        disabled={!selected.size || uploading}
        onPress={() => uploadSelected().catch((err) => setNotice(err instanceof Error ? err.message : "Upload failed"))}
        accessibilityRole="button"
        accessibilityLabel={uploadLabel}
      >
        <UploadGlyph />
        <Text style={styles.uploadCtaLabel}>{uploadLabel}</Text>
      </Pressable>
      <Modal visible={settingsOpen} transparent animationType="fade" onRequestClose={() => setSettingsOpen(false)}>
        <Pressable style={styles.modalScrim} onPress={() => setSettingsOpen(false)}>
          <Pressable style={styles.profileCard} onPress={() => undefined}>
            <Text style={styles.profileTitle}>Settings</Text>
            <Text style={styles.profileCopy}>Photo Vault reads photos and videos stored on this phone, including items saved from Google Photos. Cloud-only Google Photos items need to be saved to the phone first.</Text>
            <Pressable style={styles.profileSignOut} onPress={() => setSettingsOpen(false)} accessibilityRole="button" accessibilityLabel="Done">
              <Text style={styles.profileSignOutLabel}>Done</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const PAGE_GAP = 16;

function stillSource(asset: AssetView, kind: "thumb" | "preview" | "poster") {
  const uri = mediaUrl(asset, kind);
  // Signed URLs change on every request, so cache by asset instead.
  return uri ? { uri, cacheKey: `${asset.id}-${kind}` } : null;
}

const ViewerPage = memo(function ViewerPage({ asset, active, width, height }: { asset: AssetView; active: boolean; width: number; height: number }) {
  const zoomRef = useRef<ScrollViewInstance>(null);
  const zoomed = useRef(false);
  const proxy = asset.type === "video" ? mediaUrl(asset, "proxy") : null;
  const still = stillSource(asset, "preview") ?? stillSource(asset, "poster");
  const size = { width, height };

  useEffect(() => {
    if (Platform.OS !== "ios" || active || !zoomed.current) return;
    zoomed.current = false;
    zoomRef.current?.scrollResponderZoomTo({ x: 0, y: 0, width, height, animated: false });
  }, [active, height, width]);

  if (proxy && active) return <View style={size}><VideoStage uri={proxy} /></View>;
  if (!still) {
    return (
      <View style={[size, styles.viewerPageEmpty]}>
        <View style={styles.placeholder}>
          <Text style={styles.placeholderLabel}>{proxy ? "Video" : tilePlaceholderLabel(asset) ?? "Preview unavailable"}</Text>
        </View>
      </View>
    );
  }
  return (
    <ScrollView
      ref={zoomRef}
      style={size}
      maximumZoomScale={4}
      minimumZoomScale={1}
      centerContent
      bouncesZoom
      alwaysBounceVertical={false}
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
      scrollEventThrottle={32}
      onScroll={(event) => { zoomed.current = (event.nativeEvent.zoomScale ?? 1) > 1.01; }}
    >
      <ExpoImage source={still} placeholder={stillSource(asset, "thumb")} placeholderContentFit="contain" style={size} contentFit="contain" />
    </ScrollView>
  );
});

function ViewerPager({ items, index, width, height, onIndexChange }: {
  items: AssetView[];
  index: number;
  width: number;
  height: number;
  onIndexChange: (index: number) => void;
}) {
  const listRef = useRef<FlatList<AssetView>>(null);
  const [initialIndex] = useState(index);
  const shownIndex = useRef(index);
  const dragging = useRef(false);
  const pageWidth = width + PAGE_GAP;

  // Follow thumbnail taps. Swipes have already moved the list.
  useEffect(() => {
    const distance = Math.abs(index - shownIndex.current);
    if (!distance) return;
    dragging.current = false;
    shownIndex.current = index;
    listRef.current?.scrollToIndex({ index, animated: distance === 1 });
  }, [index]);

  return (
    <FlatList
      ref={listRef}
      style={[styles.viewerPager, { width: pageWidth }]}
      data={items}
      extraData={index}
      horizontal
      pagingEnabled
      keyExtractor={(item) => item.id}
      initialScrollIndex={initialIndex}
      initialNumToRender={1}
      maxToRenderPerBatch={2}
      windowSize={5}
      showsHorizontalScrollIndicator={false}
      getItemLayout={(_, itemIndex) => ({ length: pageWidth, offset: pageWidth * itemIndex, index: itemIndex })}
      scrollEventThrottle={16}
      onScrollBeginDrag={() => { dragging.current = true; }}
      onScroll={(event) => {
        if (!dragging.current) return;
        const next = Math.max(0, Math.min(items.length - 1, Math.round(event.nativeEvent.contentOffset.x / pageWidth)));
        if (next === shownIndex.current) return;
        shownIndex.current = next;
        onIndexChange(next);
      }}
      renderItem={({ item, index: itemIndex }) => (
        <View style={{ width: pageWidth, height }}>
          <ViewerPage asset={item} active={itemIndex === index} width={width} height={height} />
        </View>
      )}
    />
  );
}

function ViewerScreen({
  initialId,
  onClose,
  onChanged,
  onAddToAlbum,
  onDeleted,
  albumPicker,
}: {
  initialId: string;
  onClose: () => void;
  onChanged: () => void;
  onAddToAlbum: (id: string) => void;
  onDeleted: (id: string) => void;
  albumPicker: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const stripRef = useRef<FlatList<AssetView>>(null);
  const [id, setId] = useState(initialId);
  const [detail, setDetail] = useState<AssetView | null>(null);
  const [neighbors, setNeighbors] = useState<AssetView[]>([]);
  const [infoOpen, setInfoOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [people, setPeople] = useState<Person[]>([]);
  const [namingFace, setNamingFace] = useState<AssetFace | null>(null);
  const [notice, setNotice] = useState("");
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    let cancelled = false;
    setNotice("");
    api.getAsset(id).then((result) => { if (!cancelled) setDetail(result.asset); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [id]);

  useEffect(() => {
    let cancelled = false;
    async function loadNeighbors() {
      let cursor: string | null = null;
      do {
        const params = new URLSearchParams({ sort: "captured", order: "desc" });
        if (cursor) params.set("cursor", cursor);
        const page = await api.listAssets(params);
        if (cancelled) return;
        setNeighbors((current) => {
          const known = new Set(current.map((item) => item.id));
          return [...current, ...page.items.filter((item) => !known.has(item.id))];
        });
        cursor = page.cursor;
      } while (cursor);
    }
    loadNeighbors().catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    api.listPeople().then((result) => setPeople(result.people)).catch(() => undefined);
  }, []);

  async function refreshFaces(target: string) {
    const [listed, fresh] = await Promise.all([api.listPeople(), api.getAsset(target)]);
    setPeople(listed.people);
    setDetail((current) => (current?.id === target ? fresh.asset : current));
  }

  const index = neighbors.findIndex((item) => item.id === id);
  const asset = detail?.id === id ? detail : neighbors[index] ?? null;
  const pages = index >= 0 ? neighbors : asset ? [asset] : [];

  useEffect(() => {
    if (index < 0) return;
    stripRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true });
  }, [index, neighbors.length]);

  async function toggleFavorite() {
    if (!asset) return;
    const next = await api.setFavorite(asset.id, !asset.favorite);
    const apply = (item: AssetView) => (item.id === asset.id ? { ...item, favorite: next.asset.favorite } : item);
    setDetail((current) => (current ? apply(current) : current));
    setNeighbors((current) => current.map(apply));
    onChanged();
  }

  async function remove(target: string) {
    hapticDelete();
    await api.deleteAsset(target);
    onDeleted(target);
  }

  if (!asset) {
    return (
      <View style={[styles.center, styles.viewer]}>
        <ActivityIndicator color={colors.navy} />
      </View>
    );
  }

  return (
    <View style={[styles.viewer, { paddingTop: Platform.OS === "ios" ? 8 : insets.top }]}>
      <View style={styles.viewerGrabber} />
      <View style={styles.viewerHeader}>
        <Pressable style={styles.viewerCircle} hitSlop={6} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close">
          <Text style={styles.viewerCloseLabel}>✕</Text>
        </Pressable>
        <View style={styles.viewerHeading}>
          <Text style={styles.viewerDate}>{viewerDateLabel(asset.capturedAt)}</Text>
          <Text style={styles.viewerTime}>{viewerTimeLabel(asset.capturedAt)}</Text>
        </View>
        <Pressable style={styles.viewerCircle} hitSlop={6} onPress={() => setMoreOpen(true)} accessibilityRole="button" accessibilityLabel="More">
          <Text style={styles.viewerMoreLabel}>···</Text>
        </Pressable>
      </View>
      <View
        style={styles.stage}
        onLayout={(event) => setStageSize({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })}
      >
        {stageSize.width > 0 ? (
          <ViewerPager
            key={`${index >= 0 ? "library" : "single"}-${stageSize.width}`}
            items={pages}
            index={Math.max(index, 0)}
            width={stageSize.width}
            height={stageSize.height}
            onIndexChange={(next) => { if (pages[next]) setId(pages[next].id); }}
          />
        ) : null}
      </View>
      <View style={styles.viewerStripWrap}>
        <FlatList
          ref={stripRef}
          data={neighbors}
          horizontal
          keyExtractor={(item) => item.id}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.viewerStrip}
          getItemLayout={(_, itemIndex) => ({ length: 52, offset: 52 * itemIndex, index: itemIndex })}
          onScrollToIndexFailed={() => undefined}
          renderItem={({ item }) => {
            const active = item.id === asset.id;
            return (
              <Pressable
                onPress={() => setId(item.id)}
                accessibilityRole="button"
                accessibilityLabel={item.fileName}
                style={[styles.viewerThumb, active && styles.viewerThumbActive]}
              >
                <VaultThumb asset={item} />
              </Pressable>
            );
          }}
        />
        <Text style={styles.viewerHint}>Swipe for next, pinch to zoom</Text>
      </View>
      <View style={[styles.viewerToolbar, { paddingBottom: Math.max(insets.bottom, 12) }]}>
        <ViewerTool
          label={asset.favorite ? "Favorited" : "Favorite"}
          glyph={asset.favorite ? "♥" : "♡"}
          onPress={() => toggleFavorite().catch((err) => setNotice(err instanceof Error ? err.message : "Could not update favorite"))}
        />
        <ViewerTool label="Album" glyph="▣" onPress={() => onAddToAlbum(asset.id)} />
        <ViewerTool label="Share" glyph="↑" onPress={() => shareAsset(asset).catch((err) => setNotice(err instanceof Error ? err.message : "Could not share"))} />
        <ViewerTool label="Info" glyph="i" onPress={() => setInfoOpen(true)} />
        <ViewerTool label="Delete" glyph="⌫" danger onPress={() => confirmDelete(1, asset.type, () => {
          remove(asset.id).catch((err) => setNotice(err instanceof Error ? err.message : "Could not delete"));
        })} />
      </View>
      {notice ? <Text style={[styles.viewerNotice, { bottom: 78 + insets.bottom }]}>{notice}</Text> : null}
      <Modal visible={infoOpen} transparent animationType="fade" onRequestClose={() => setInfoOpen(false)}>
        <Pressable style={styles.modalScrim} onPress={() => setInfoOpen(false)} accessible={false}>
          <Pressable style={styles.profileCard} onPress={() => undefined} accessible={false}>
            <Text style={styles.profileTitle}>Info</Text>
            {asset.faces?.length ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.infoFaces}>
                {asset.faces.map((face) => {
                  const name = people.find((person) => person.id === face.personId)?.name;
                  return (
                    <Pressable key={face.id} style={styles.infoFace} onPress={() => setNamingFace(face)} accessibilityRole="button" accessibilityLabel={name ? `${name}, edit` : "Add name"}>
                      <FaceCrop asset={asset} face={face} size={64} />
                      <Text style={name ? styles.personNameLabel : styles.personAddLabel} numberOfLines={1}>{name || "Add name"}</Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : null}
            <Text style={styles.profileCopy}>Date taken · {takenLabel(asset)}</Text>
            <Text style={styles.profileCopy}>File size · {formatBytes(asset.byteSize)}</Text>
            <Text style={styles.profileCopy}>
              Dimensions · {asset.width && asset.height ? `${asset.width} × ${asset.height}` : "Unknown"}
            </Text>
            {locationLabel(asset) ? <Text style={styles.profileCopy}>Location · {locationLabel(asset)}</Text> : null}
            <Text style={styles.profileCopy}>AI scan · {scanStatusLabel(asset)}</Text>
            {asset.scan?.note ? <Text style={styles.profileCopy}>{asset.scan.note}</Text> : null}
            {asset.scan?.status === "failed" && asset.scan.error ? <Text style={styles.profileCopy}>Scan error · {asset.scan.error}</Text> : null}
            {asset.scan?.status === "ready" ? (
              <>
                <Text style={styles.profileCopy}>Labels · {asset.scan.labels.length ? asset.scan.labels.map((item) => `${item.name} (${Math.round(item.confidence)}%)`).join(", ") : "None"}</Text>
                <Text style={styles.profileCopy}>Objects · {asset.scan.objects.length ? asset.scan.objects.map((item) => `${item.name} (${Math.round(item.confidence)}%)`).join(", ") : "None"}</Text>
                <Text style={styles.profileCopy}>Text · {asset.scan.text.length ? asset.scan.text.map((item) => `${item.text} (${Math.round(item.confidence)}%)`).join(", ") : "None"}</Text>
              </>
            ) : null}
            {asset.hasDuplicates ? <Text style={styles.profileCopy}>Duplicates · {asset.duplicateCount} extra {asset.duplicateCount === 1 ? "copy" : "copies"} stored</Text> : null}
            <Pressable style={styles.profileSignOut} onPress={() => setInfoOpen(false)} accessibilityRole="button" accessibilityLabel="Close info">
              <Text style={styles.profileSignOutLabel}>Close</Text>
            </Pressable>
          </Pressable>
        </Pressable>
        {namingFace ? (
          <NameSheet
            target={{ asset, face: namingFace }}
            allowCorrection
            onClose={() => setNamingFace(null)}
            onChanged={() => {
              refreshFaces(asset.id).catch(() => undefined);
              onChanged();
            }}
            onSaved={() => setNamingFace(null)}
          />
        ) : null}
      </Modal>
      <Modal visible={moreOpen} transparent animationType="fade" onRequestClose={() => setMoreOpen(false)}>
        <Pressable style={styles.modalScrim} onPress={() => setMoreOpen(false)}>
          <Pressable style={styles.profileCard} onPress={() => undefined}>
            <Text style={styles.profileTitle}>Photo</Text>
            <Pressable
              style={styles.viewerMoreItem}
              onPress={() => {
                setMoreOpen(false);
                saveAssetToDevice(asset).catch((err) => setNotice(err instanceof Error ? err.message : "Could not save"));
              }}
              accessibilityRole="button"
              accessibilityLabel="Save to device"
            >
              <Text style={styles.profileCopy}>Save to this device</Text>
            </Pressable>
            <Pressable
              style={styles.viewerMoreItem}
              onPress={() => {
                setMoreOpen(false);
                setInfoOpen(true);
              }}
              accessibilityRole="button"
              accessibilityLabel="Info"
            >
              <Text style={styles.profileCopy}>Info</Text>
            </Pressable>
            <Pressable style={styles.profileSignOut} onPress={() => setMoreOpen(false)} accessibilityRole="button" accessibilityLabel="Close menu">
              <Text style={styles.profileSignOutLabel}>Close</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
      {albumPicker}
    </View>
  );
}

function ViewerTool({ label, glyph, onPress, danger }: { label: string; glyph: string; onPress: () => void; danger?: boolean }) {
  return (
    <Pressable style={styles.viewerTool} onPress={onPress} accessibilityRole="button" accessibilityLabel={label}>
      <Text style={[styles.viewerToolGlyph, danger && styles.viewerToolDanger]}>{glyph}</Text>
      <Text style={[styles.viewerToolLabel, danger && styles.viewerToolDanger]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  shell: { flex: 1, backgroundColor: colors.white },
  body: { flex: 1 },
  keptHidden: { opacity: 0, zIndex: -1 },
  page: { padding: 16, paddingBottom: 32 },
  pageFlex: { flex: 1, paddingHorizontal: 20, paddingTop: 8, paddingBottom: 8 },
  uploadPage: { backgroundColor: colors.white },
  home: { flex: 1, backgroundColor: colors.white },
  homePage: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 48 },
  headerRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", minHeight: 44 },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 8 },
  homeTitle: { fontSize: 34, color: colors.navy, fontWeight: "800", flexShrink: 1 },
  headerTextButton: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center", paddingHorizontal: 8 },
  headerTextButtonLabel: { color: colors.navy, fontWeight: "700", fontSize: 16 },
  iconButton: { minWidth: 44, minHeight: 44, borderRadius: 22, backgroundColor: colors.track, alignItems: "center", justifyContent: "center" },
  profileButton: { minWidth: 44, minHeight: 44, borderRadius: 22, backgroundColor: colors.navy, alignItems: "center", justifyContent: "center" },
  searchIcon: { width: 18, height: 18 },
  searchLens: { width: 12, height: 12, borderRadius: 6, borderWidth: 2, borderColor: colors.navy },
  searchHandle: { position: "absolute", width: 7, height: 2, backgroundColor: colors.navy, right: 0, bottom: 2, transform: [{ rotate: "45deg" }] },
  profileGlyph: { alignItems: "center", justifyContent: "center" },
  profileHead: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.white, marginBottom: 2 },
  profileBody: { width: 16, height: 8, borderTopLeftRadius: 8, borderTopRightRadius: 8, backgroundColor: colors.white },
  backupGlyph: { width: 22, height: 18, alignItems: "center", justifyContent: "center" },
  backupCloud: { width: 18, height: 12, borderRadius: 8, borderWidth: 1.5 },
  backupMark: { position: "absolute", fontSize: 10, fontWeight: "800" },
  backupCount: { position: "absolute", right: 2, top: 2, color: colors.copper, fontSize: 10, fontWeight: "800" },
  searchField: { marginTop: 12, borderRadius: 14, backgroundColor: colors.track, paddingHorizontal: 14, paddingVertical: 12, color: colors.navy, fontSize: 16, minHeight: 44 },
  segmentTrack: { flexDirection: "row", backgroundColor: colors.track, borderRadius: 999, padding: 4, minHeight: 44, marginTop: 16 },
  groupingTrack: { marginTop: 12, flexDirection: "row", alignSelf: "flex-end", backgroundColor: colors.track, borderRadius: 999, padding: 3, gap: 2 },
  groupingRow: { marginTop: 8, alignItems: "flex-end" },
  groupingChip: { minHeight: 32, paddingHorizontal: 12, borderRadius: 999, alignItems: "center", justifyContent: "center" },
  groupingChipActive: { backgroundColor: colors.navy },
  groupingChipLabel: { color: colors.navySoft, fontWeight: "600", fontSize: 13 },
  groupingChipLabelActive: { color: colors.white },
  gearIcon: { width: 18, height: 18, alignItems: "center", justifyContent: "center" },
  gearRing: { width: 14, height: 14, borderRadius: 7, borderWidth: 2, borderColor: colors.navy },
  gearHub: { position: "absolute", width: 5, height: 5, borderRadius: 2.5, backgroundColor: colors.navy },
  refreshIcon: { width: 18, height: 18, alignItems: "center", justifyContent: "center" },
  refreshArc: { width: 13, height: 13, borderRadius: 7, borderWidth: 2, borderColor: colors.navy, borderTopColor: "transparent" },
  refreshHead: { position: "absolute", top: 1, right: 2, width: 0, height: 0, borderLeftWidth: 3.5, borderRightWidth: 3.5, borderBottomWidth: 5, borderLeftColor: "transparent", borderRightColor: "transparent", borderBottomColor: colors.navy, transform: [{ rotate: "40deg" }] },
  uploadGlyph: { width: 16, height: 16, alignItems: "center", justifyContent: "center" },
  uploadGlyphStem: { width: 2, height: 8, backgroundColor: colors.white, borderRadius: 1 },
  uploadGlyphHead: { position: "absolute", top: 1, width: 8, height: 8, borderLeftWidth: 2, borderTopWidth: 2, borderColor: colors.white, transform: [{ rotate: "45deg" }] },
  uploadGlyphBase: { position: "absolute", bottom: 1, width: 12, height: 2, backgroundColor: colors.white, borderRadius: 1 },
  segment: { flex: 1, alignItems: "center", justifyContent: "center", minHeight: 44, borderRadius: 999 },
  segmentActive: { backgroundColor: colors.navy },
  segmentLabel: { color: colors.navySoft, fontWeight: "600" },
  segmentLabelActive: { color: colors.white },
  dayHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", marginBottom: 10 },
  dayCount: { color: colors.navySoft, fontSize: 13 },
  emptyCopy: { color: colors.navySoft, marginTop: 16 },
  mosaicTile: { backgroundColor: colors.tileBlue, overflow: "hidden", borderRadius: 16 },
  mosaicRow: { flexDirection: "row", gap: MOSAIC_GAP },
  mosaicWrap: { flexDirection: "row", flexWrap: "wrap", gap: MOSAIC_GAP },
  overflowBadge: { position: "absolute", right: 8, bottom: 8, backgroundColor: "rgba(28,43,74,0.88)", borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 },
  overflowLabel: { color: colors.white, fontSize: 12, fontWeight: "700" },
  dayGrid: { flexDirection: "row", flexWrap: "wrap", gap: GRID_GAP },
  checkMark: { position: "absolute", top: 8, left: 8, width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: colors.white, backgroundColor: "rgba(28,43,74,0.28)", alignItems: "center", justifyContent: "center" },
  checkMarkOn: { backgroundColor: colors.navy },
  checkMarkLabel: { color: colors.white, fontWeight: "800", fontSize: 13 },
  favoriteBadge: { position: "absolute", top: 8, right: 8, color: colors.white, fontSize: 14 },
  modalScrim: { flex: 1, backgroundColor: "rgba(16,24,40,0.35)", justifyContent: "flex-end", padding: 20 },
  profileCard: { backgroundColor: colors.white, borderRadius: 20, padding: 20, gap: 8 },
  profileTitle: { fontSize: 22, color: colors.navy, fontWeight: "700" },
  profileCopy: { color: colors.navySoft },
  menuRow: { minHeight: 44, justifyContent: "center" },
  menuRowLabel: { color: colors.navy, fontSize: 17, fontWeight: "600" },
  profileSignOut: { marginTop: 8, backgroundColor: colors.navy, borderRadius: 999, minHeight: 44, alignItems: "center", justifyContent: "center" },
  profileSignOutLabel: { color: colors.white, fontWeight: "700" },
  tabBar: { flexDirection: "row", alignItems: "flex-end", borderTopWidth: 1, borderTopColor: colors.hairline, backgroundColor: colors.white, paddingTop: 10, minHeight: 64 },
  tabItem: { flex: 1, alignItems: "center", justifyContent: "center", gap: 4, minHeight: 44, paddingBottom: 4 },
  tabCenter: { width: 88, alignItems: "center", justifyContent: "flex-end" },
  uploadFab: { width: 64, height: 64, borderRadius: 32, backgroundColor: colors.navy, alignItems: "center", justifyContent: "center", marginTop: -30, borderWidth: 4, borderColor: colors.white, shadowColor: "#1C2B4A", shadowOpacity: 0.18, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 4 },
  uploadFabActive: { borderColor: "#D5DCE8", borderWidth: 5 },
  uploadFabLabel: { color: colors.white, fontSize: 34, lineHeight: 36, fontWeight: "400" },
  timelineGlyph: { width: 18, height: 18, flexDirection: "row", flexWrap: "wrap", gap: 3 },
  timelineGlyphCell: { width: 7, height: 7, borderRadius: 2, borderWidth: 1.5 },
  albumsGlyph: { width: 18, height: 16, borderWidth: 1.5, borderRadius: 3, alignItems: "center", justifyContent: "center" },
  albumsGlyphInner: { width: 10, height: 8, borderWidth: 1.5, borderRadius: 2 },
  peopleGlyph: { width: 18, height: 18, alignItems: "center", justifyContent: "space-between" },
  peopleGlyphHead: { width: 8, height: 8, borderRadius: 4, borderWidth: 1.5 },
  peopleGlyphBody: { width: 16, height: 8, borderTopLeftRadius: 8, borderTopRightRadius: 8, borderWidth: 1.5 },
  backButton: { minHeight: 44, justifyContent: "center", alignSelf: "flex-start", paddingRight: 16 },
  peopleLoading: { marginTop: 32 },
  peopleGrid: { flexDirection: "row", flexWrap: "wrap", marginTop: 20, rowGap: 20 },
  personCard: { width: "33.33%", alignItems: "center", paddingHorizontal: 4 },
  personName: { minHeight: 44, alignItems: "center", justifyContent: "center", maxWidth: "100%", paddingTop: 4 },
  personNameLabel: { color: colors.navy, fontSize: 15, fontWeight: "700" },
  personAddLabel: { color: colors.copper, fontSize: 15, fontWeight: "700" },
  personHeader: { flexDirection: "row", alignItems: "center", gap: 14, marginBottom: 16 },
  personHeading: { flex: 1, gap: 2 },
  personTitle: { color: colors.navy, fontSize: 24, fontWeight: "800" },
  selectHint: { color: colors.navySoft, marginBottom: 12 },
  // Leaves room for the upload button, which rises above the tab bar.
  assignBar: { paddingHorizontal: 20, paddingBottom: 32, borderTopWidth: 1, borderTopColor: colors.hairline },
  assignIdle: { opacity: 0.4 },
  infoFaces: { gap: 12, paddingVertical: 4 },
  infoFace: { width: 76, minHeight: 44, alignItems: "center", gap: 4 },
  actionBar: { flexDirection: "row", borderTopWidth: 1, borderTopColor: colors.hairline, backgroundColor: colors.white, paddingTop: 8, paddingHorizontal: 8 },
  actionBarButton: { flex: 1, minHeight: 44, alignItems: "center", justifyContent: "center", paddingHorizontal: 4 },
  actionBarLabel: { color: colors.navy, fontWeight: "700", fontSize: 12, textAlign: "center" },
  albumRow: { minHeight: 52, justifyContent: "center", borderBottomWidth: 1, borderBottomColor: colors.hairline },
  albumRowLabel: { color: colors.navy, fontSize: 18, fontWeight: "600" },
  center: { flex: 1, backgroundColor: colors.paper, alignItems: "center", justifyContent: "center", padding: 20 },
  cardWrap: { width: "100%" },
  card: { width: "100%", backgroundColor: colors.surface, borderRadius: 20, padding: 20, gap: 8 },
  title: { fontSize: 32, color: colors.ink, fontWeight: "600" },
  dayTitle: { fontSize: 20, color: colors.navy, fontWeight: "700" },
  muted: { color: colors.muted, marginTop: 4 },
  label: { color: colors.ink, marginTop: 8 },
  input: { borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 12, backgroundColor: "#fff", minHeight: 44 },
  error: { color: colors.danger, marginTop: 8 },
  primary: { backgroundColor: colors.espresso, borderRadius: 999, minHeight: 44, paddingHorizontal: 16, alignItems: "center", justifyContent: "center", marginTop: 12 },
  primaryLabel: { color: "#fff", fontWeight: "600" },
  secondary: { borderWidth: 1, borderColor: colors.line, borderRadius: 999, minHeight: 44, paddingHorizontal: 14, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  secondaryLabel: { color: colors.ink },
  dangerLabel: { color: colors.danger },
  row: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginVertical: 12 },
  uploadSubtitle: { color: colors.navySoft, marginTop: 8, fontSize: 15, lineHeight: 21 },
  uploadStatusRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 18, marginBottom: 14, gap: 12 },
  hideUploadedRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", minHeight: 44, marginBottom: 12 },
  hideUploadedSwitch: { alignSelf: "center" },
  hideUploadedLabel: { color: colors.navy, fontSize: 16, fontWeight: "600" },
  tileUploadedShade: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(255,255,255,0.55)" },
  uploadStatusCopy: { flex: 1, gap: 2 },
  uploadPendingCount: { color: colors.navy, fontWeight: "800", fontSize: 16 },
  uploadSelectedCount: { color: colors.navySoft, fontSize: 13 },
  uploadStatusActions: { flexDirection: "row", alignItems: "center", gap: 10 },
  clearSelectionLabel: { color: colors.navy, fontWeight: "700", fontSize: 15 },
  uploadCta: { marginTop: 12, marginBottom: 8, backgroundColor: colors.navy, borderRadius: 999, minHeight: 54, paddingHorizontal: 18, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10 },
  uploadCtaDisabled: { opacity: 0.45 },
  uploadCtaLabel: { color: colors.white, fontWeight: "700", fontSize: 17 },
  uploadRow: { gap: UPLOAD_GAP, marginBottom: UPLOAD_GAP },
  uploadActions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginVertical: 12 },
  uploadPrimary: { backgroundColor: colors.espresso, borderRadius: 999, minHeight: 44, paddingHorizontal: 16, paddingVertical: 10, alignItems: "center", justifyContent: "center" },
  uploadSecondary: { borderWidth: 1, borderColor: colors.line, borderRadius: 999, minHeight: 44, paddingHorizontal: 16, paddingVertical: 10, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  uploadSecondaryDisabled: { opacity: 0.55 },
  uploadStatus: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 12, minHeight: 44 },
  uploadStatusBody: { flex: 1, gap: 8 },
  uploadStatusLabel: { color: colors.navy, fontWeight: "700", fontSize: 15 },
  uploadProgressTrack: { height: 8, borderRadius: 999, backgroundColor: colors.track, overflow: "hidden" },
  uploadProgressFill: { height: "100%", borderRadius: 999, backgroundColor: colors.copper },
  uploadProgressFillDone: { backgroundColor: colors.forest },
  uploadProgressFillFailed: { backgroundColor: colors.danger },
  uploadDoneMark: { width: 28, height: 28, borderRadius: 14, backgroundColor: colors.forest, alignItems: "center", justifyContent: "center" },
  uploadDoneLabel: { color: colors.white, fontWeight: "800", fontSize: 16 },
  uploadFailMark: { width: 28, height: 28, borderRadius: 14, backgroundColor: colors.danger, alignItems: "center", justifyContent: "center" },
  uploadFailLabel: { color: colors.white, fontWeight: "800", fontSize: 16 },
  syncNotice: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: 8, marginTop: 12, paddingVertical: 8, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface },
  syncNoticeLabel: { color: colors.ink, fontSize: 14, fontWeight: "600" },
  dayBlock: { marginTop: 22 },
  libraryList: { flex: 1 },
  gridTile: { backgroundColor: colors.placeholder, overflow: "hidden", borderRadius: 16, borderWidth: 2, borderColor: "transparent" },
  gridTileSelected: { borderColor: colors.navy },
  gridTileEmpty: { },
  tileImage: { width: "100%", height: "100%" },
  tilePlaceholder: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", padding: 6, backgroundColor: colors.tileBlue },
  tileSpinner: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", backgroundColor: colors.placeholder },
  tileUploadOverlay: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(28,43,74,0.45)" },
  tileProgressTrack: { position: "absolute", left: 6, right: 6, bottom: 6, height: 4, borderRadius: 999, backgroundColor: "rgba(255,255,255,0.35)", overflow: "hidden" },
  tileProgressFill: { height: "100%", backgroundColor: colors.copper },
  tileDoneMark: { position: "absolute", right: 6, top: 6, width: 22, height: 22, borderRadius: 11, backgroundColor: colors.forest, alignItems: "center", justifyContent: "center" },
  tileDoneLabel: { color: colors.white, fontWeight: "800", fontSize: 12 },
  tileFailMark: { position: "absolute", right: 6, top: 6, width: 22, height: 22, borderRadius: 11, backgroundColor: colors.danger, alignItems: "center", justifyContent: "center" },
  tileFailLabel: { color: colors.white, fontWeight: "800", fontSize: 13 },
  libraryLoading: { flex: 1, alignItems: "center", justifyContent: "center" },
  tileNote: { color: colors.ink, fontSize: 11, fontWeight: "600", textAlign: "center" },
  badge: { position: "absolute", right: 4, bottom: 4, color: "#fff", backgroundColor: "rgba(42,36,32,0.82)", paddingHorizontal: 4, fontSize: 11 },
  selectDot: { position: "absolute", top: 8, left: 8, width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: colors.white, backgroundColor: "rgba(255,255,255,0.28)", alignItems: "center", justifyContent: "center" },
  selectDotOn: { backgroundColor: colors.navy, borderColor: colors.navy },
  selectDotLabel: { color: colors.white, fontWeight: "800", fontSize: 12 },
  tabLabel: { color: colors.navySoft, fontSize: 11 },
  tabLabelActive: { color: colors.navy, fontWeight: "700" },
  viewer: { flex: 1, backgroundColor: colors.white },
  viewerHeader: { minHeight: 56, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  viewerHeading: { flex: 1, alignItems: "center", paddingHorizontal: 8 },
  viewerDate: { color: colors.navy, fontSize: 17, fontWeight: "700" },
  viewerTime: { color: colors.navySoft, fontSize: 13, marginTop: 2 },
  viewerCircle: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.track, alignItems: "center", justifyContent: "center" },
  viewerCloseLabel: { color: colors.navy, fontSize: 16, fontWeight: "700" },
  viewerGrabber: { alignSelf: "center", width: 36, height: 5, borderRadius: 3, backgroundColor: colors.placeholder },
  viewerMoreLabel: { color: colors.navy, fontSize: 18, fontWeight: "700", letterSpacing: 1 },
  stage: { flex: 1, overflow: "hidden", backgroundColor: colors.white },
  viewerPager: { position: "absolute", left: 0, top: 0, bottom: 0 },
  viewerPageEmpty: { alignItems: "center", justifyContent: "center" },
  stageMedia: { width: "100%", height: "100%" },
  placeholder: { width: 220, height: 220, backgroundColor: colors.track, alignItems: "center", justifyContent: "center", padding: 16 },
  placeholderLabel: { color: colors.navySoft, fontSize: 16, fontWeight: "600", textAlign: "center" },
  viewerStripWrap: { paddingTop: 12, paddingBottom: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline },
  viewerStrip: { paddingHorizontal: 16, gap: 8, alignItems: "center" },
  viewerThumb: { width: 44, height: 44, borderRadius: 8, overflow: "hidden", backgroundColor: colors.placeholder, borderWidth: 2, borderColor: "transparent" },
  viewerThumbActive: { borderColor: colors.navy },
  viewerHint: { color: colors.navySoft, fontSize: 12, textAlign: "center", marginTop: 10 },
  viewerToolbar: { flexDirection: "row", justifyContent: "space-around", alignItems: "flex-start", paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline },
  viewerTool: { minWidth: 64, minHeight: 52, alignItems: "center", justifyContent: "center", gap: 4 },
  viewerToolGlyph: { color: colors.navy, fontSize: 20, lineHeight: 22 },
  viewerToolLabel: { color: colors.navy, fontSize: 11, fontWeight: "600" },
  viewerToolDanger: { color: colors.danger },
  viewerNotice: { position: "absolute", left: 16, right: 16, color: colors.danger, textAlign: "center" },
  viewerMoreItem: { minHeight: 44, justifyContent: "center" },
  toast: { position: "absolute", left: 16, right: 16, backgroundColor: colors.espresso, borderRadius: 12, padding: 14, flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  toastCopy: { color: "#f7f1e8", flex: 1, paddingRight: 12 },
  toastAction: { color: "#D5DCE8", fontWeight: "600" },
  toastActionHit: { minHeight: 44, minWidth: 44, alignItems: "center", justifyContent: "center" },
});
