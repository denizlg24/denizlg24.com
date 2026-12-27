import { describe, expect, test } from "bun:test";
import { Queue } from "@/lib/compile/queue";

async function settle() {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function visitor(queue: Queue, signal?: AbortSignal) {
  const abort = new AbortController();
  const moves: number[] = [];
  const visit = {
    state: "waiting" as "waiting" | "inside" | "refused",
    moves,
    abort: () => abort.abort(),
    leave: () => {},
  };
  queue
    .enter((ahead) => moves.push(ahead), signal ?? abort.signal)
    .then(
      (leave) => {
        visit.state = "inside";
        visit.leave = leave;
      },
      () => {
        visit.state = "refused";
      },
    );
  return visit;
}

const states = (visits: { state: string }[]) =>
  visits.map((visit) => visit.state);

describe("Queue", () => {
  test("lets in as many as it is wide and holds the rest", async () => {
    const queue = new Queue(2);
    const visits = [1, 2, 3, 4].map(() => visitor(queue));
    await settle();
    expect(states(visits)).toEqual(["inside", "inside", "waiting", "waiting"]);
  });

  test("lets the waiting in one by one, in the order they came", async () => {
    const queue = new Queue(1);
    const visits = [1, 2, 3].map(() => visitor(queue));
    await settle();
    expect(states(visits)).toEqual(["inside", "waiting", "waiting"]);
    visits[0]?.leave();
    await settle();
    expect(states(visits)).toEqual(["inside", "inside", "waiting"]);
    visits[1]?.leave();
    await settle();
    expect(states(visits)).toEqual(["inside", "inside", "inside"]);
  });

  test("a place freed with nobody waiting is there for the next", async () => {
    const queue = new Queue(1);
    const first = visitor(queue);
    await settle();
    first.leave();
    const second = visitor(queue);
    await settle();
    expect(second.state).toBe("inside");
  });

  test("a newcomer does not overtake someone already waiting", async () => {
    const queue = new Queue(1);
    const inside = visitor(queue);
    const waiting = visitor(queue);
    await settle();
    inside.leave();
    const newcomer = visitor(queue);
    await settle();
    expect(waiting.state).toBe("inside");
    expect(newcomer.state).toBe("waiting");
  });

  test("tells the waiting how many are ahead, and again as it shrinks", async () => {
    const queue = new Queue(1);
    const inside = visitor(queue);
    const next = visitor(queue);
    const last = visitor(queue);
    await settle();
    const nearest = next.moves.at(-1);
    if (nearest === undefined)
      throw new Error("the first waiting was not told");
    expect(last.moves.at(-1)).toBe(nearest + 1);

    inside.leave();
    await settle();
    expect(next.state).toBe("inside");
    expect(last.moves.at(-1)).toBe(nearest);
  });

  test("aborting while waiting rejects and moves the ones behind up", async () => {
    const queue = new Queue(1);
    const inside = visitor(queue);
    const quitter = visitor(queue);
    const behind = visitor(queue);
    await settle();
    const before = behind.moves.at(-1);
    if (before === undefined) throw new Error("the one behind was not told");

    quitter.abort();
    await settle();
    expect(quitter.state).toBe("refused");
    expect(behind.state).toBe("waiting");
    expect(behind.moves.at(-1)).toBe(before - 1);

    inside.leave();
    await settle();
    expect(behind.state).toBe("inside");
  });

  test("leaving twice frees one place", async () => {
    const queue = new Queue(1);
    const visits = [1, 2, 3].map(() => visitor(queue));
    await settle();
    visits[0]?.leave();
    visits[0]?.leave();
    await settle();
    expect(states(visits)).toEqual(["inside", "inside", "waiting"]);
  });

  test("leaving again later does not take away someone else's place", async () => {
    const queue = new Queue(1);
    const visits = [1, 2, 3].map(() => visitor(queue));
    await settle();
    visits[0]?.leave();
    await settle();
    visits[0]?.leave();
    await settle();
    expect(visits[2]?.state).toBe("waiting");
  });

  test("an aborted signal is refused and takes no place", async () => {
    const queue = new Queue(1);
    const refused = visitor(queue, AbortSignal.abort());
    const next = visitor(queue);
    await settle();
    expect(refused.state).toBe("refused");
    expect(next.state).toBe("inside");
  });

  test("an aborted signal is refused when the queue is full too", async () => {
    const queue = new Queue(1);
    const inside = visitor(queue);
    const refused = visitor(queue, AbortSignal.abort());
    const waiting = visitor(queue);
    await settle();
    expect(refused.state).toBe("refused");
    inside.leave();
    await settle();
    expect(waiting.state).toBe("inside");
  });

  test("aborting once inside does not let another in before leaving", async () => {
    const queue = new Queue(1);
    const inside = visitor(queue);
    const waiting = visitor(queue);
    await settle();
    inside.abort();
    await settle();
    expect(waiting.state).toBe("waiting");
    inside.leave();
    await settle();
    expect(waiting.state).toBe("inside");
  });

  test("never holds more than its width through a busy day", async () => {
    const WIDTH = 3;
    const queue = new Queue(WIDTH);
    let inside = 0;
    let most = 0;
    let served = 0;
    let refused = 0;
    const visits = Array.from({ length: 60 }, async (_, index) => {
      const abort = new AbortController();
      if (index % 7 === 6) setTimeout(() => abort.abort(), index % 5);
      let leave: () => void;
      try {
        leave = await queue.enter(() => {}, abort.signal);
      } catch {
        refused++;
        return;
      }
      inside++;
      most = Math.max(most, inside);
      await new Promise((resolve) => setTimeout(resolve, index % 4));
      inside--;
      served++;
      leave();
      if (index % 3 === 0) leave();
    });
    await Promise.all(visits);
    expect(most).toBe(WIDTH);
    expect(served + refused).toBe(60);
    expect(served).toBeGreaterThanOrEqual(52);
  });
});
