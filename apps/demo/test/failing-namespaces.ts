// Durable Object namespaces that fail as an unreachable object would, or that
// count the calls made to them, for a test to put in place of a real binding
// through `app.vars`.

/** The real namespace, with each stub it hands out looked up through `get`. */
function withStubs<N extends object>(real: N, get: ProxyHandler<DurableObjectStub>["get"]): N {
  const namespace = real as unknown as DurableObjectNamespace;
  const stub = (id: DurableObjectId) => new Proxy(namespace.get(id), { get });
  return new Proxy(real, {
    get: (target, property) => {
      if (property === "get") return stub;
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** The names of the methods a namespace's stubs have: those of its Durable Object class. */
type MethodOf<T> = { [K in keyof T]: T[K] extends (...args: any[]) => unknown ? K : never }[keyof T] & string;

/** A namespace whose stubs answer these methods with the given functions instead. */
export function overriding<T extends Rpc.DurableObjectBranded>(
  real: DurableObjectNamespace<T>,
  methods: { [K in MethodOf<T>]?: (...args: any[]) => Promise<unknown> },
): DurableObjectNamespace<T> {
  return withStubs(real, (target, property) =>
    property in methods ? methods[property as MethodOf<T>] : Reflect.get(target, property),
  );
}

/** A namespace whose objects reject every call to `method`. */
export function rejecting<T extends Rpc.DurableObjectBranded>(
  real: DurableObjectNamespace<T>,
  method: MethodOf<T>,
): DurableObjectNamespace<T> {
  const reject = async () => {
    throw new Error(`${method} failed`);
  };
  return withStubs(real, (target, property) => (property === method ? reject : Reflect.get(target, property)));
}

/** A namespace whose stubs pass every call through, recording each method called, in order, in `calls`. */
export function counting<N extends object>(real: N): { namespace: N; calls: string[] } {
  const calls: string[] = [];
  const namespace = withStubs(real, (target, property) => {
    const value = Reflect.get(target, property);
    if (typeof property !== "string" || typeof value !== "function") return value;
    return (...args: unknown[]) => {
      calls.push(property);
      return value(...args);
    };
  });
  return { namespace, calls };
}
