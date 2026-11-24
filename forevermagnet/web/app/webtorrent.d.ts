declare module "webtorrent/dist/webtorrent.min.js" {
  interface Torrent {
    infoHash: string;
    torrentFile: Uint8Array;
    files: ({ name: string; length: number } & AsyncIterable<Uint8Array<ArrayBuffer>>)[];
    on(event: "download", listener: () => void): void;
    once(event: "error", listener: (error: Error) => void): void;
  }
  export default class WebTorrent {
    constructor(options: { dht: false; lsd: false; natUpnp: false; natPmp: false });
    once(event: "error", listener: (error: Error) => void): void;
    add(source: string | Uint8Array, options: { deselect: true; destroyStoreOnDestroy: true; path: string; storeCacheSlots: number },
      ready: (torrent: Torrent) => void): Torrent;
    destroy(): void;
    destroyed: boolean;
  }
}
