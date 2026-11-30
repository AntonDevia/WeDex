import type { Track } from "../shared/types";
export interface Candidate {
  id: string;
  source: string;
  title: string;
  artist: string;
  format: "MP3" | "На сайте";
  duration: number;
  downloadable: boolean;
  markers: string[];
  pageUrl?: string;
  downloadNote?: string;
}
export interface TrackProvider {
  readonly id: string;
  searchTrack(
    artist: string,
    title: string,
    metadata: Partial<Track>,
  ): Promise<Candidate[]>;
  getCandidates(): Candidate[];
  getPreview(candidateId: string): Promise<string>;
  getDownloadableAudio(candidateId: string): Promise<File>;
  dispose(): void;
}
