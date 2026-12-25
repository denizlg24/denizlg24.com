import "server-only";

import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";

import {
  type Attributes,
  decodeResponse,
  encodeRequest,
  type IppRequest,
  type IppResponse,
  numbers,
  type OutgoingAttribute,
  texts,
} from "./encoding";

const OPERATION = {
  printJob: 0x0002,
  cancelJob: 0x0008,
  getJob: 0x0009,
  getPrinter: 0x000b,
} as const;

const STATUS = {
  notFound: 0x0406,
  gone: 0x0407,
  formatNotSupported: 0x040a,
  versionNotSupported: 0x0503,
  deviceError: 0x0504,
  temporary: 0x0505,
  notAccepting: 0x0506,
  busy: 0x0507,
} as const;
const FIRST_ERROR = 0x0400;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/** Nothing was sent: the printer is off, asleep or elsewhere. */
export class PrinterUnreachableError extends Error {}
/** The connection broke after the document started going over. */
export class PrinterLostError extends Error {}
export class IppError extends Error {
  constructor(
    readonly status: number,
    detail: string | undefined,
  ) {
    super(detail || `IPP status 0x${status.toString(16)}`);
  }

  get retryable(): boolean {
    return (
      this.status === STATUS.busy ||
      this.status === STATUS.notAccepting ||
      this.status === STATUS.temporary ||
      this.status === STATUS.deviceError
    );
  }

  get missing(): boolean {
    return this.status === STATUS.notFound || this.status === STATUS.gone;
  }

  get unreadable(): boolean {
    return this.status === STATUS.formatNotSupported;
  }
}

function collect(response: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    response.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_RESPONSE_BYTES) {
        response.destroy(new Error("The printer's answer is too large"));
      } else {
        chunks.push(chunk);
      }
    });
    response.on("end", () => resolve(Buffer.concat(chunks)));
    response.on("error", reject);
  });
}

function post(uri: string, body: Buffer, timeoutMs: number): Promise<Buffer> {
  const { protocol, hostname, port, pathname } = new URL(uri);
  const secure = protocol === "ipps:";
  const options = {
    host: hostname,
    port: port || 631,
    path: pathname || "/",
    method: "POST",
    // A kept connection the printer has since closed would look like a lost job.
    agent: false,
    headers: {
      "Content-Type": "application/ipp",
      "Content-Length": body.length,
      Accept: "application/ipp",
    },
    timeout: timeoutMs,
    // Printers sign their own certificates, and one at a private address has
    // no name a public authority could vouch for.
    rejectUnauthorized: false,
  };
  return new Promise((resolve, reject) => {
    let connected = false;
    const fail = (error: Error) =>
      reject(
        connected
          ? new PrinterLostError(error.message)
          : new PrinterUnreachableError(error.message),
      );
    const send = secure ? httpsRequest : httpRequest;
    const request = send(options, (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(
          new PrinterUnreachableError(
            `The printer answered HTTP ${response.statusCode}`,
          ),
        );
        return;
      }
      collect(response).then(resolve, fail);
    });
    request.on("socket", (socket) => {
      const ready = () => {
        connected = true;
      };
      if (socket.connecting) {
        socket.once(secure ? "secureConnect" : "connect", ready);
      } else {
        ready();
      }
    });
    request.on("timeout", () => request.destroy(new Error("Timed out")));
    request.on("error", fail);
    request.end(body);
  });
}

let lastRequestId = 0;

async function call(
  uri: string,
  message: Omit<IppRequest, "version" | "requestId" | "operationAttributes"> & {
    attributes?: readonly OutgoingAttribute[];
  },
  timeoutMs: number,
): Promise<IppResponse> {
  const { attributes = [], ...rest } = message;
  const attempt = async (version: IppRequest["version"]) => {
    lastRequestId = (lastRequestId % 0x7fffffff) + 1;
    const body = encodeRequest({
      ...rest,
      version,
      requestId: lastRequestId,
      // The first three must come first and in this order.
      operationAttributes: [
        { name: "attributes-charset", tag: "charset", value: "utf-8" },
        {
          name: "attributes-natural-language",
          tag: "language",
          value: "en",
        },
        { name: "printer-uri", tag: "uri", value: uri },
        ...attributes,
      ],
    });
    return decodeResponse(await post(uri, body, timeoutMs));
  };
  let response = await attempt([2, 0]);
  if (response.status === STATUS.versionNotSupported) {
    response = await attempt([1, 1]);
  }
  if (response.status >= FIRST_ERROR) {
    throw new IppError(
      response.status,
      texts(response.operation, "status-message")[0],
    );
  }
  return response;
}

export async function getPrinter(
  uri: string,
  timeoutMs = 5_000,
): Promise<Attributes> {
  const { printer } = await call(
    uri,
    {
      operation: OPERATION.getPrinter,
      attributes: [
        {
          name: "requested-attributes",
          tag: "keyword",
          value: "all",
        },
      ],
    },
    timeoutMs,
  );
  return printer;
}

export async function printJob(
  uri: string,
  job: {
    person: string;
    format: string;
    document: Buffer;
    attributes: readonly OutgoingAttribute[];
  },
): Promise<number> {
  const response = await call(
    uri,
    {
      operation: OPERATION.printJob,
      attributes: [
        { name: "requesting-user-name", tag: "name", value: job.person },
        // The printer's screen shows this to whoever walks past.
        { name: "job-name", tag: "name", value: `${job.person}’s printing` },
        { name: "document-format", tag: "mimeType", value: job.format },
      ],
      jobAttributes: job.attributes,
      document: job.document,
    },
    120_000,
  );
  const [id] = numbers(response.job, "job-id");
  if (id === undefined) throw new PrinterLostError("The printer named no job");
  return id;
}

export type RemoteState = "waiting" | "done" | "cancelled" | "aborted";

export async function getJobState(
  uri: string,
  jobId: number,
): Promise<RemoteState> {
  const { job } = await call(
    uri,
    {
      operation: OPERATION.getJob,
      attributes: [{ name: "job-id", tag: "integer", value: jobId }],
    },
    8_000,
  );
  switch (numbers(job, "job-state")[0]) {
    case 7:
      return "cancelled";
    case 8:
      return "aborted";
    case 9:
      return "done";
    default:
      return "waiting";
  }
}

export async function cancelRemoteJob(
  uri: string,
  jobId: number,
  person: string,
): Promise<void> {
  await call(
    uri,
    {
      operation: OPERATION.cancelJob,
      attributes: [
        { name: "job-id", tag: "integer", value: jobId },
        { name: "requesting-user-name", tag: "name", value: person },
      ],
    },
    8_000,
  );
}
