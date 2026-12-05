// Dijkstra over the junction graph. The graph is undirected: one-way
// carriageways can be driven either way, which barely moves a national tree.
export function makeRouter(net) {
  const { nj, adjPtr, adjTo, adjLink } = net;
  let heapKey = new Float64Array(1 << 17);
  let heapVal = new Int32Array(1 << 17);

  // sources: junction indices. cost: per-link cost array.
  // Returns the shortest-path tree towards the sources:
  //   dist[v]        cost from v to its nearest source
  //   parent[v]      next junction on the way there (-1 at a source)
  //   parentLink[v]  the link taken to parent[v]
  //   order[0..count) junctions in the order they were settled (nearest first)
  //   basin[v]       index into `sources` of the source v ends up at
  return function route(sources, cost) {
    const dist = new Float64Array(nj).fill(Infinity);
    const parent = new Int32Array(nj).fill(-1);
    const parentLink = new Int32Array(nj).fill(-1);
    const basin = new Int32Array(nj).fill(-1);
    const order = new Int32Array(nj);
    const done = new Uint8Array(nj);
    let count = 0;
    let size = 0;

    const push = (key, val) => {
      if (size === heapKey.length) {
        const k2 = new Float64Array(size * 2);
        k2.set(heapKey);
        heapKey = k2;
        const v2 = new Int32Array(size * 2);
        v2.set(heapVal);
        heapVal = v2;
      }
      let i = size++;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heapKey[p] <= key) break;
        heapKey[i] = heapKey[p];
        heapVal[i] = heapVal[p];
        i = p;
      }
      heapKey[i] = key;
      heapVal[i] = val;
    };
    const pop = () => {
      const top = heapVal[0];
      const key = heapKey[--size];
      const val = heapVal[size];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= size) break;
        if (c + 1 < size && heapKey[c + 1] < heapKey[c]) c++;
        if (heapKey[c] >= key) break;
        heapKey[i] = heapKey[c];
        heapVal[i] = heapVal[c];
        i = c;
      }
      heapKey[i] = key;
      heapVal[i] = val;
      return top;
    };

    sources.forEach((s, i) => {
      if (dist[s] === 0) return;
      dist[s] = 0;
      basin[s] = i;
      push(0, s);
    });
    while (size > 0) {
      const u = pop();
      if (done[u]) continue; // stale heap entry
      done[u] = 1;
      order[count++] = u;
      const du = dist[u];
      for (let k = adjPtr[u]; k < adjPtr[u + 1]; k++) {
        const v = adjTo[k];
        const nd = du + cost[adjLink[k]];
        if (nd < dist[v]) {
          dist[v] = nd;
          parent[v] = u;
          parentLink[v] = adjLink[k];
          basin[v] = basin[u];
          push(nd, v);
        }
      }
    }
    return { dist, parent, parentLink, basin, order, count };
  };
}

// Push each junction's own weight down the tree, so flow[v] is everything whose
// route passes through v.
export function accumulate(tree, own) {
  const flow = Float64Array.from(own);
  const { order, parent, count } = tree;
  for (let i = count - 1; i >= 0; i--) {
    const v = order[i];
    const p = parent[v];
    if (p >= 0 && flow[v] > 0) flow[p] += flow[v];
  }
  return flow;
}
