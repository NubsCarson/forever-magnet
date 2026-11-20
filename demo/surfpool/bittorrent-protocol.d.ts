declare module "bittorrent-protocol" {
  import { Duplex } from "node:stream";

  type BlockReply = (error: Error | null, block?: Uint8Array) => void;

  // The demo uses the v5 wire protocol over TCP.
  export default class Wire extends Duplex {
    handshake(infoHash: string, peerId: string): void;
    bitfield(bits: Uint8Array): void;
    interested(): void;
    unchoke(): void;
    request(index: number, offset: number, length: number, reply: BlockReply): void;
    on(event: "interested", listener: () => void): this;
    on(event: "error", listener: (error: Error) => void): this;
    on(event: "request", listener: (index: number, offset: number, length: number, reply: BlockReply) => void): this;
    once(event: "handshake", listener: (infoHash: string) => void): this;
  }
}
