export const STORAGE_BUCKETS = {
  SPLAT_FILES: "splat-files",
  THUMBNAILS: "thumbnails",
  ASSETS: "assets",
} as const;

export function splatFilePath(orgId: string, tourId: string, sceneId: string, format: string): string {
  return `${orgId}/${tourId}/${sceneId}/scene.${format}`;
}

export function thumbnailPath(orgId: string, tourId: string, sceneId: string): string {
  return `${orgId}/${tourId}/${sceneId}/thumbnail.webp`;
}

export function assetPath(orgId: string, type: string, filename: string): string {
  return `${orgId}/${type}/${filename}`;
}
