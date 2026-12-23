import { errorBody } from "../errors";
import {
  asNumber,
  asObject,
  asString,
  type JsonObject,
  objects,
} from "../json";
import type { Collector, ToolCall, Usage } from "./collector";
import { contentText, measure, messageText } from "./shared";
import type { Dialect } from "./types";

function responsesUsage(value: JsonObject | undefined): Usage {
  return {
    prompt: asNumber(value?.input_tokens),
    completion: asNumber(value?.output_tokens),
    cached: asNumber(asObject(value?.input_tokens_details)?.cached_tokens),
  };
}

function finishReason(response: JsonObject | undefined): string | null {
  return (
    asString(asObject(response?.incomplete_details)?.reason) ??
    asString(response?.status) ??
    null
  );
}

function callItem(collector: Collector, item: JsonObject): ToolCall {
  return collector.addTool(
    asString(item.call_id) ?? asString(item.id) ?? null,
    asString(item.name) ?? "",
  );
}

export const responses: Dialect = {
  endpoint: "responses",
  family: "openai",
  path: "/v1/responses",
  maxTokenFields: ["max_output_tokens"],
  inputText(body) {
    const items =
      typeof body.input === "string"
        ? [{ user: true, text: body.input }]
        : objects(body.input).map((item) => ({
            user: item.role === "user",
            text: messageText(item),
          }));
    return measure(body, [
      { user: false, text: asString(body.instructions) ?? "" },
      ...items,
    ]);
  },

  errorEvents(error, traceId) {
    const detail = errorBody(error, "openai");
    const code = error.code;
    const message = error.message;
    const events = [
      { type: "error", code, message, param: null },
      {
        type: "response.failed",
        response: {
          id: `resp_${traceId}`,
          object: "response",
          status: "failed",
          ...detail,
        },
      },
    ];
    return events
      .map((data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`)
      .join("");
  },

  reader(collector) {
    const calls = new Map<string, ToolCall>();
    const items: JsonObject[] = [];
    let final: JsonObject | undefined;
    let timings: JsonObject | undefined;
    let id: string | undefined;
    let model: string | undefined;
    return {
      event(data) {
        const type = asString(data.type);
        const response = asObject(data.response);
        id = asString(response?.id) ?? id;
        model = asString(response?.model) ?? model;
        timings = asObject(data.timings) ?? timings;
        collector.addTimings(data.timings);
        if (type === "error" || (!type && data.error)) {
          return collector.fail(asObject(data.error) ?? data);
        }
        switch (type) {
          case "response.output_text.delta":
            collector.addOutput(asString(data.delta));
            break;
          case "response.reasoning_text.delta":
          case "response.reasoning_summary_text.delta":
            collector.addReasoning(asString(data.delta));
            break;
          case "response.output_item.added": {
            const item = asObject(data.item);
            if (item?.type !== "function_call") break;
            const tool = callItem(collector, item);
            for (const ref of [item.id, item.call_id]) {
              const key = asString(ref);
              if (key) calls.set(key, tool);
            }
            break;
          }
          case "response.function_call_arguments.delta": {
            const tool =
              calls.get(asString(data.item_id) ?? "") ?? collector.tools.at(-1);
            if (tool) collector.addArguments(tool, asString(data.delta));
            break;
          }
          case "response.output_item.done": {
            const item = asObject(data.item);
            if (!item) break;
            items.push(item);
            if (item.type !== "function_call") break;
            const tool =
              calls.get(asString(item.call_id) ?? "") ??
              calls.get(asString(item.id) ?? "") ??
              callItem(collector, item);
            tool.arguments = asString(item.arguments) ?? tool.arguments;
            break;
          }
          case "response.completed":
          case "response.incomplete":
            final = response;
            collector.complete = true;
            collector.addUsage(responsesUsage(asObject(response?.usage)));
            collector.addTimings(response?.timings);
            collector.finishReason = finishReason(response);
            break;
          case "response.failed":
            final = response;
            collector.fail(asObject(response?.error));
            break;
        }
      },
      assembled() {
        const output =
          objects(final?.output).length > 0 ? objects(final?.output) : items;
        const result: JsonObject = {
          ...(final ?? {
            id: id ?? null,
            object: "response",
            model: model ?? null,
            status: "incomplete",
          }),
          output:
            output.length > 0
              ? output
              : [
                  {
                    type: "message",
                    role: "assistant",
                    content: [{ type: "output_text", text: collector.output }],
                  },
                ],
        };
        if (timings) result.timings = timings;
        return result;
      },
    };
  },

  body(body, collector) {
    collector.addUsage(responsesUsage(asObject(body.usage)));
    collector.addTimings(body.timings);
    for (const item of objects(body.output)) {
      if (item.type === "reasoning") {
        collector.addReasoning(
          contentText(item.content) || contentText(item.summary),
        );
      } else if (item.type === "function_call") {
        collector.addArguments(
          callItem(collector, item),
          asString(item.arguments),
        );
      } else {
        collector.addOutput(contentText(item.content));
      }
    }
    collector.finishReason = finishReason(body);
  },
};
