import type {
  ExecRunInput,
  ExecRunner,
  ExecRunResult,
} from "@repo/cloud-core/platform";
import { execServerFrameSchema } from "@repo/schemas/cloud";
import WebSocket from "ws";

import type { DeployAgentProxy } from "../deploy/proxy";

/** Output past this is dropped as it arrives; the answer is cut to 16 KB anyway. */
const OUTPUT_CAP_BYTES = 256 * 1_024;

export interface AgentExecRunnerOptions {
  agent: Pick<DeployAgentProxy, "websocketTarget">;
}

/**
 * Runs a command to completion through the deploy agent's exec socket, the
 * channel the console's Console tab uses, non-interactively: no input is sent
 * and the first `exit` frame ends it. The pty merges stderr into the output.
 * At the deadline the socket is closed, which hangs the pty up.
 */
export function createAgentExecRunner(
  options: AgentExecRunnerOptions,
): ExecRunner {
  return {
    run(input: ExecRunInput): Promise<ExecRunResult> {
      const query = new URLSearchParams();
      query.set("deployment", input.deploymentId);
      for (const part of input.command) query.append("command", part);
      const target = options.agent.websocketTarget(
        `/containers/${encodeURIComponent(input.containerId)}/exec?${query}`,
      );
      return new Promise<ExecRunResult>((resolve) => {
        const decoder = new TextDecoder();
        let output = "";
        let bytes = 0;
        let settled = false;
        const socket = new WebSocket(target.url, {
          headers: target.headers,
          handshakeTimeout: 10_000,
        });

        const finish = (result: Omit<ExecRunResult, "output">) => {
          if (settled) return;
          settled = true;
          clearTimeout(deadline);
          output += decoder.decode();
          socket.terminate();
          resolve({ ...result, output });
        };
        const deadline = setTimeout(
          () => finish({ exitCode: null, timedOut: true }),
          input.timeoutMs,
        );

        socket.on("message", (data, isBinary) => {
          if (isBinary) {
            if (bytes >= OUTPUT_CAP_BYTES) return;
            const chunk = Array.isArray(data)
              ? Buffer.concat(data)
              : data instanceof ArrayBuffer
                ? Buffer.from(data)
                : data;
            bytes += chunk.byteLength;
            output += decoder.decode(chunk, { stream: true });
            return;
          }
          let frame: unknown;
          try {
            frame = JSON.parse(data.toString());
          } catch {
            return;
          }
          const parsed = execServerFrameSchema.safeParse(frame);
          if (!parsed.success) return;
          if (parsed.data.t === "exit") {
            finish({ exitCode: parsed.data.code, timedOut: false });
          } else if (parsed.data.t === "error") {
            output += `${parsed.data.message}\n`;
            finish({ exitCode: null, timedOut: false });
          }
        });
        socket.on("close", () => finish({ exitCode: null, timedOut: false }));
        socket.on("error", () => finish({ exitCode: null, timedOut: false }));
      });
    },
  };
}
