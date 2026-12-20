export type TrackPoint = { x: number; y: number; dx: number; dy: number };

export type TrackPath = {
  length: number;
  points: { x: number; y: number }[];
  pieceCount: number;
  pointAt(s: number): TrackPoint;
  backtrack(s: number, gap: number): number;
};

export function buildTrackPathFromLdtk(world: unknown): TrackPath | null;
