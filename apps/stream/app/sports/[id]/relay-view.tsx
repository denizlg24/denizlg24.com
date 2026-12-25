"use client";

import type { LiveSource } from "@repo/schemas/stream/sports";
import { ArrowLeft } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { closeSportsRelay, openSportsRelay } from "./relay-actions";

type Status = "connecting" | "ready" | "failed";

export function RelayView({
  event,
  title,
  sources,
  iceServers,
  onBack,
  onFallback,
}: {
  event: string;
  title: string;
  sources: LiveSource[];
  iceServers: RTCIceServer[];
  onBack: () => void;
  onFallback: () => void;
}) {
  const [selected, setSelected] = useState(sources[0].id);
  return (
    <div className="flex size-full min-h-0 flex-col bg-black text-white">
      <div className="flex flex-wrap items-center gap-3 p-3 sm:px-6">
        <button
          type="button"
          className="p-2"
          aria-label="Back"
          onClick={onBack}
        >
          <ArrowLeft className="size-5" />
        </button>
        <h1 className="flex-1 truncate font-semibold">{title}</h1>
        {sources.length > 1 && (
          <select
            aria-label="Stream"
            className="max-w-full rounded-md bg-black px-2 py-2"
            value={selected}
            onChange={(event) => setSelected(event.target.value)}
          >
            {sources.map(({ id, label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        )}
      </div>
      <RelayVideo
        key={selected}
        event={event}
        source={selected}
        iceServers={iceServers}
        onFallback={onFallback}
      />
    </div>
  );
}

function RelayVideo({
  event,
  source,
  iceServers,
  onFallback,
}: {
  event: string;
  source: string;
  iceServers: RTCIceServer[];
  onFallback: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [status, setStatus] = useState<Status>("connecting");
  // Each refresh brings new credentials; only a new peer should take them.
  const [peerIceServers] = useState(iceServers);

  useEffect(() => {
    const surface = video.current;
    if (!surface) return;
    let active = true;
    let peer: RTCPeerConnection | undefined;
    let relayId: string | undefined;
    const fail = () => {
      if (!active) return;
      active = false;
      peer?.close();
      if (relayId) void closeSportsRelay(relayId).catch(() => undefined);
      setStatus("failed");
    };
    const connect = async () => {
      const connection = new RTCPeerConnection({
        iceServers: peerIceServers,
      });
      peer = connection;
      connection.addTransceiver("video", { direction: "recvonly" });
      connection.addTransceiver("audio", { direction: "recvonly" });
      connection.ontrack = ({ streams }) => {
        if (!active || !streams[0] || surface.srcObject === streams[0]) return;
        surface.srcObject = streams[0];
        void surface.play().catch(() => undefined);
      };
      connection.onconnectionstatechange = () => {
        if (connection.connectionState === "failed") fail();
      };
      await connection.setLocalDescription(await connection.createOffer());
      await new Promise<void>((resolve) => {
        const complete = () => {
          connection.removeEventListener("icegatheringstatechange", gathered);
          clearTimeout(timer);
          resolve();
        };
        const gathered = () => {
          if (connection.iceGatheringState === "complete") complete();
        };
        const timer = setTimeout(complete, 6_000);
        connection.addEventListener("icegatheringstatechange", gathered);
        gathered();
      });
      const offer = connection.localDescription?.sdp;
      if (!active || !offer) return;
      const reply = await openSportsRelay(event, source, offer);
      if (!reply) return fail();
      if (!active) {
        void closeSportsRelay(reply.id).catch(() => undefined);
        return;
      }
      relayId = reply.id;
      await connection.setRemoteDescription({
        type: "answer",
        sdp: reply.answer,
      });
    };
    // Let React dispose of the initial development-only effect before
    // allocating a worker.
    const start = setTimeout(() => void connect().catch(fail), 0);
    const timeout = setTimeout(() => {
      if (peer?.connectionState !== "connected") fail();
    }, 70_000);
    return () => {
      const shouldClose = active;
      active = false;
      clearTimeout(start);
      clearTimeout(timeout);
      peer?.close();
      surface.srcObject = null;
      if (shouldClose && relayId)
        void closeSportsRelay(relayId).catch(() => undefined);
    };
  }, [event, source, peerIceServers]);

  return (
    <div className="relative min-h-0 flex-1">
      {/* biome-ignore lint/a11y/useMediaCaption: The live provider supplies no caption track for relaying. */}
      <video
        ref={video}
        className="absolute inset-0 size-full"
        controls
        playsInline
        onLoadedMetadata={() =>
          setStatus((current) => (current === "connecting" ? "ready" : current))
        }
      />
      {status !== "ready" && (
        <div className="absolute inset-0 grid place-items-center bg-black p-4">
          {status === "connecting" ? (
            <p role="status">Connecting to the live stream…</p>
          ) : (
            <div className="text-center">
              <p role="status">Couldn’t start the live relay.</p>
              <button
                type="button"
                className="mt-4 rounded-full bg-white px-5 py-3 font-semibold text-black"
                onClick={onFallback}
              >
                Try provider player
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
