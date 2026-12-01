'use client';

import { graphlib, layout as dagreLayout } from '@dagrejs/dagre';
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import Link from 'next/link';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import type { JobPreviewData } from '@/lib/job-preview';
import type { GraphLevel, GraphNode, GraphRoot } from '@/lib/queries/graph';
import type { Params } from '@/lib/urls';

// --- tree state -----------------------------------------------------------------------------

type Kind = GraphNode['kind'] | 'search';

interface Entry {
  id: string;
  kind: Kind;
  label: string;
  sub: string | null;
  count: number | null;
  publicId?: string;
  href?: string;
  offset?: number;
  parent: string | null;
  /** Child ids in display order; null until the level has been loaded. */
  children: string[] | null;
  expanded: boolean;
}

type Tree = Record<string, Entry>;

function entryOf(node: GraphNode, parent: string): Entry {
  return { ...node, parent, children: null, expanded: false };
}

function initialTree(root: GraphRoot, level: GraphLevel | null): Tree {
  const tree: Tree = {
    [root.id]: {
      id: root.id,
      kind: 'search',
      label: root.label,
      sub: root.sub,
      count: root.count,
      parent: null,
      children: level ? [] : null,
      expanded: true,
    },
  };
  if (level) return addLevel(tree, level, false);
  return tree;
}

/** Adds a loaded level under its parent. With `append`, it replaces the parent's "more" node. */
function addLevel(tree: Tree, level: GraphLevel, append: boolean): Tree {
  const parent = tree[level.parent];
  if (!parent) return tree;
  const next: Tree = { ...tree };
  const kept = append
    ? (parent.children ?? []).filter((id) => {
        if (next[id]?.kind !== 'more') return true;
        delete next[id];
        return false;
      })
    : [];
  const added = [...level.children, ...(level.more ? [level.more] : [])];
  for (const node of added) {
    if (!next[node.id]) next[node.id] = entryOf(node, parent.id);
  }
  const ids = [...kept, ...added.map((n) => n.id).filter((id) => !kept.includes(id))];
  next[parent.id] = { ...parent, children: ids, expanded: true };
  return next;
}

function visibleIds(tree: Tree, rootId: string): string[] {
  const out: string[] = [];
  const walk = (id: string) => {
    const entry = tree[id];
    if (!entry) return;
    out.push(id);
    if (entry.expanded) entry.children?.forEach(walk);
  };
  walk(rootId);
  return out;
}

function pathTo(tree: Tree, id: string): string[] {
  const names: string[] = [];
  let current = tree[id]?.parent ?? null;
  while (current) {
    const entry = tree[current];
    if (!entry || entry.kind === 'search') break;
    names.unshift(entry.label);
    current = entry.parent;
  }
  return names;
}

function isLevel(value: unknown): value is GraphLevel {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<GraphLevel>;
  return typeof v.parent === 'string' && Array.isArray(v.children) && typeof v.total === 'number';
}

function isPreview(value: unknown): value is JobPreviewData {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<JobPreviewData>;
  return typeof v.publicId === 'string' && typeof v.title === 'string';
}

// --- layout ---------------------------------------------------------------------------------

const SIZES: Record<Kind, { width: number; height: number }> = {
  search: { width: 184, height: 88 },
  skill: { width: 176, height: 56 },
  salary: { width: 176, height: 56 },
  distance: { width: 176, height: 56 },
  company: { width: 196, height: 64 },
  job: { width: 260, height: 64 },
  more: { width: 196, height: 48 },
};

const FLOW_TYPE: Record<Kind, 'search' | 'group' | 'job' | 'more'> = {
  search: 'search',
  skill: 'group',
  salary: 'group',
  distance: 'group',
  company: 'group',
  job: 'job',
  more: 'more',
};

interface NodeData extends Record<string, unknown> {
  entry: Entry;
}
type FlowNode = Node<NodeData>;

/** Left-to-right dagre layout of the visible part of the tree. */
function layoutTree(tree: Tree, rootId: string): { nodes: FlowNode[]; edges: Edge[] } {
  const ids = visibleIds(tree, rootId);
  const g = new graphlib.Graph();
  g.setGraph({ rankdir: 'LR', nodesep: 24, ranksep: 72, marginx: 32, marginy: 32 });
  g.setDefaultEdgeLabel(() => ({}));
  const edges: Edge[] = [];
  for (const id of ids) {
    const entry = tree[id];
    if (!entry) continue;
    g.setNode(id, { ...SIZES[entry.kind] });
    if (entry.parent && tree[entry.parent]) {
      g.setEdge(entry.parent, id);
      edges.push({
        id: `${entry.parent}>${id}`,
        source: entry.parent,
        target: id,
        type: 'smoothstep',
        focusable: false,
        selectable: false,
        ariaLabel: `From ${tree[entry.parent]?.label ?? 'search'} to ${entry.label}`,
      });
    }
  }
  // Children stay in the order the API sent them (biggest first): nodes are added depth-first
  // and dagre is told not to reshuffle a rank to chase fewer crossings, which a tree never has.
  dagreLayout(g, { disableOptimalOrderHeuristic: true });
  const nodes = ids.flatMap<FlowNode>((id) => {
    const entry = tree[id];
    const placed = g.node(id) as { x: number; y: number } | undefined;
    if (!entry || !placed) return [];
    const size = SIZES[entry.kind];
    return [
      {
        id,
        type: FLOW_TYPE[entry.kind],
        position: { x: placed.x - size.width / 2, y: placed.y - size.height / 2 },
        width: size.width,
        height: size.height,
        data: { entry },
        draggable: false,
        selectable: false,
        focusable: false,
        sourcePosition: Position.Right,
        targetPosition: Position.Left,
      },
    ];
  });
  return { nodes, edges };
}

// --- node components ------------------------------------------------------------------------

interface GraphActions {
  activate: (id: string) => void;
  onKey: (id: string, event: KeyboardEvent<HTMLButtonElement>) => void;
  selectedId: string | null;
  loadingId: string | null;
}

const GraphContext = createContext<GraphActions | null>(null);

function useGraph(): GraphActions {
  const value = useContext(GraphContext);
  if (!value) throw new Error('Graph nodes must render inside GraphExplorer');
  return value;
}

const NODE_BASE =
  'nodrag nopan box-border flex h-full w-full items-center rounded-xl px-3.5 py-2 text-left text-sm leading-5';

function NodeText({ entry, strong = true }: { entry: Entry; strong?: boolean }) {
  return (
    <span className="block min-w-0">
      <span className={`block truncate ${strong ? 'font-bold' : ''}`}>{entry.label}</span>
      {entry.sub ? <span className="block truncate">{entry.sub}</span> : null}
    </span>
  );
}

function SearchNode({ data }: NodeProps<FlowNode>) {
  const { entry } = data;
  const graph = useGraph();
  return (
    <>
      <button
        type="button"
        data-graph-node={entry.id}
        onKeyDown={(event) => graph.onKey(entry.id, event)}
        aria-label={`Search: ${entry.label}${entry.sub ? `, ${entry.sub}` : ''}, ${entry.count ?? 0} jobs`}
        className={`${NODE_BASE} cursor-default border border-ink bg-ink text-white`}
      >
        <span className="block min-w-0">
          <span className="block truncate text-[15px] font-bold">{entry.label}</span>
          {entry.sub ? <span className="block truncate">{entry.sub}</span> : null}
          <span className="block">
            {(entry.count ?? 0).toLocaleString('en-US')} {entry.count === 1 ? 'job' : 'jobs'}
          </span>
        </span>
      </button>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </>
  );
}

function GroupNode({ data }: NodeProps<FlowNode>) {
  const { entry } = data;
  const graph = useGraph();
  const loading = graph.loadingId === entry.id;
  return (
    <>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <button
        type="button"
        data-graph-node={entry.id}
        aria-expanded={entry.expanded}
        aria-busy={loading || undefined}
        title={entry.label}
        onClick={() => graph.activate(entry.id)}
        onKeyDown={(event) => graph.onKey(entry.id, event)}
        className={`${NODE_BASE} text-ink ${
          entry.expanded
            ? 'border-2 border-accent bg-accent-soft'
            : 'border border-edge bg-white shadow-[0_1px_2px_rgba(17,24,39,0.08)] hover:bg-canvas'
        }`}
      >
        <NodeText entry={entry} />
      </button>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </>
  );
}

function JobNode({ data }: NodeProps<FlowNode>) {
  const { entry } = data;
  const graph = useGraph();
  const selected = graph.selectedId === entry.id;
  return (
    <>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <button
        type="button"
        data-graph-node={entry.id}
        aria-pressed={selected}
        title={entry.label}
        onClick={() => graph.activate(entry.id)}
        onKeyDown={(event) => graph.onKey(entry.id, event)}
        className={`${NODE_BASE} border-2 text-ink shadow-[0_1px_2px_rgba(17,24,39,0.08)] ${
          selected ? 'border-accent bg-accent-soft' : 'border-edge bg-white hover:bg-canvas'
        }`}
      >
        <NodeText entry={entry} />
      </button>
    </>
  );
}

function MoreNode({ data }: NodeProps<FlowNode>) {
  const { entry } = data;
  const graph = useGraph();
  const loading = graph.loadingId === entry.id;
  return (
    <>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <button
        type="button"
        data-graph-node={entry.id}
        aria-busy={loading || undefined}
        onClick={() => graph.activate(entry.id)}
        onKeyDown={(event) => graph.onKey(entry.id, event)}
        className={`${NODE_BASE} border border-dashed border-slate-500 bg-canvas font-semibold text-accent-dark hover:bg-white`}
      >
        <span className="block truncate">{loading ? 'Loading' : entry.label}</span>
      </button>
    </>
  );
}

const ignoreNodeClick = () => undefined;

const NODE_TYPES = { search: SearchNode, group: GroupNode, job: JobNode, more: MoreNode };

function focusNode(id: string): void {
  const element = document.querySelector<HTMLElement>(`[data-graph-node="${CSS.escape(id)}"]`);
  element?.focus({ preventScroll: true });
}

// --- the explorer ---------------------------------------------------------------------------

export interface GraphExplorerProps {
  /** The active filters as URL params. */
  params: Params;
  group: string;
  root: GraphRoot;
  /** The first level, rendered on the server so the graph has content on first paint. */
  level: GraphLevel;
}

function Outline({ tree, id }: { tree: Tree; id: string }) {
  const entry = tree[id];
  if (!entry) return null;
  const children = entry.expanded ? (entry.children ?? []) : [];
  return (
    <li>
      {entry.kind === 'job' && entry.href ? (
        <Link href={entry.href}>
          {entry.label}
          {entry.sub ? `, ${entry.sub}` : ''}
        </Link>
      ) : (
        <span>
          {entry.label}
          {entry.sub ? `, ${entry.sub}` : ''}
          {entry.kind === 'search' ? `, ${entry.count ?? 0} jobs` : ''}
        </span>
      )}
      {children.length > 0 ? (
        <ul>
          {children.map((child) => (
            <Outline key={child} tree={tree} id={child} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function Explorer({ params, group, root, level }: GraphExplorerProps) {
  const flow = useReactFlow<FlowNode>();
  const [tree, setTree] = useState<Tree>(() => initialTree(root, level));
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<{ id: string; path: string[] } | null>(null);
  const [preview, setPreview] = useState<JobPreviewData | null>(null);
  const [previewState, setPreviewState] = useState<'idle' | 'loading' | 'error'>('idle');

  const graph = useMemo(() => layoutTree(tree, root.id), [tree, root.id]);
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>(graph.nodes);
  const treeRef = useRef(tree);
  treeRef.current = tree;
  const positions = useRef(new Map<string, { x: number; y: number }>());
  /** What to bring into view (and optionally focus) once the next layout is on screen. */
  const reveal = useRef<{ ids: string[]; focus?: string } | null>(null);
  const canvas = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setNodes(graph.nodes);
    positions.current = new Map(
      graph.nodes.map((n) => [
        n.id,
        { x: n.position.x + (n.width ?? 0) / 2, y: n.position.y + (n.height ?? 0) / 2 },
      ]),
    );
    const pending = reveal.current;
    if (!pending) return;
    reveal.current = null;
    // Show the whole tree while it still fits at a readable size; otherwise the new branch.
    const box = canvas.current;
    const right = Math.max(...graph.nodes.map((n) => n.position.x + (n.width ?? 0)));
    const bottom = Math.max(...graph.nodes.map((n) => n.position.y + (n.height ?? 0)));
    const wholeTreeFits =
      box !== null && right * 0.7 <= box.clientWidth && bottom * 0.7 <= box.clientHeight;
    const ids = wholeTreeFits ? graph.nodes.map((n) => n.id) : pending.ids;
    const timer = setTimeout(() => {
      void flow.fitView({
        nodes: ids.map((id) => ({ id })),
        duration: 300,
        padding: 0.15,
        maxZoom: 1,
        minZoom: 0.5,
      });
      if (pending.focus) focusNode(pending.focus);
    }, 60);
    return () => clearTimeout(timer);
  }, [graph, setNodes, flow]);

  const fetchLevel = useCallback(
    async (parent: string, offset: number): Promise<GraphLevel> => {
      const query = new URLSearchParams({ ...params, group, parent });
      if (offset > 0) query.set('offset', String(offset));
      const response = await fetch(`/api/graph?${query.toString()}`);
      const body: unknown = await response.json();
      if (!response.ok || !isLevel(body)) throw new Error('graph request failed');
      return body;
    },
    [params, group],
  );

  const activate = useCallback(
    (id: string) => {
      const entry = treeRef.current[id];
      if (!entry || entry.kind === 'search') return;

      if (entry.kind === 'job') {
        setSelected({ id, path: pathTo(treeRef.current, id) });
        if (!entry.publicId) return;
        setPreviewState('loading');
        fetch(`/api/jobs/${encodeURIComponent(entry.publicId)}`)
          .then(async (response) => {
            const body: unknown = await response.json();
            if (!response.ok || !isPreview(body)) throw new Error('preview failed');
            setPreview(body);
            setPreviewState('idle');
          })
          .catch(() => {
            setPreview(null);
            setPreviewState('error');
          });
        return;
      }

      if (entry.kind === 'more') {
        const parent = entry.parent;
        if (!parent) return;
        setLoadingId(id);
        setError(null);
        fetchLevel(parent, entry.offset ?? 0)
          .then((loaded) => {
            const firstNew = loaded.children[0]?.id;
            reveal.current = {
              ids: [parent, ...loaded.children.map((n) => n.id)],
              focus: firstNew,
            };
            setTree((current) => addLevel(current, loaded, true));
          })
          .catch(() => setError('More results could not be loaded. Try again.'))
          .finally(() => setLoadingId(null));
        return;
      }

      // Group or company: open or close its branch.
      if (entry.expanded) {
        setTree((current) => {
          const now = current[id];
          return now ? { ...current, [id]: { ...now, expanded: false } } : current;
        });
        return;
      }
      if (entry.children) {
        reveal.current = { ids: [id, ...entry.children] };
        setTree((current) => {
          const now = current[id];
          return now ? { ...current, [id]: { ...now, expanded: true } } : current;
        });
        return;
      }
      setLoadingId(id);
      setError(null);
      fetchLevel(id, 0)
        .then((loaded) => {
          reveal.current = { ids: [id, ...loaded.children.map((n) => n.id)] };
          setTree((current) => addLevel(current, { ...loaded, parent: id }, false));
        })
        .catch(() => setError('That branch could not be loaded. Try again.'))
        .finally(() => setLoadingId(null));
    },
    [fetchLevel],
  );

  const onKey = useCallback(
    (id: string, event: KeyboardEvent<HTMLButtonElement>) => {
      const current = treeRef.current;
      const entry = current[id];
      if (!entry) return;
      let target: string | undefined;
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        const siblings = entry.parent ? (current[entry.parent]?.children ?? []) : [id];
        const index = siblings.indexOf(id);
        target = siblings[index + (event.key === 'ArrowDown' ? 1 : -1)];
      } else if (event.key === 'ArrowLeft') {
        target = entry.parent ?? undefined;
      } else if (event.key === 'ArrowRight') {
        if (entry.expanded) target = entry.children?.[0];
        else if (entry.kind !== 'job' && entry.kind !== 'more') activate(id);
      } else {
        return;
      }
      event.preventDefault();
      if (!target) return;
      focusNode(target);
      const centre = positions.current.get(target);
      if (centre) {
        void flow.setCenter(centre.x, centre.y, { zoom: flow.getZoom(), duration: 200 });
      }
    },
    [activate, flow],
  );

  const actions = useMemo<GraphActions>(
    () => ({ activate, onKey, selectedId: selected?.id ?? null, loadingId }),
    [activate, onKey, selected, loadingId],
  );

  const minimapColor = useCallback((node: FlowNode) => {
    const entry = node.data.entry;
    if (entry.kind === 'search') return '#111827';
    return entry.expanded ? '#0B6E4F' : '#CBD5E1';
  }, []);

  const empty = level.children.length === 0;

  return (
    <div className="flex flex-wrap items-start gap-5">
      <section aria-label="Job graph" className="flex min-w-0 flex-[999_1_640px] flex-col gap-3">
        {empty ? (
          <div className="card flex flex-col items-start gap-3 p-5">
            <h2 className="text-base font-semibold">No jobs match these filters</h2>
            <p className="text-[15px] text-ink-3">
              Change the filters in the list view to widen the search.
            </p>
          </div>
        ) : (
          <GraphContext.Provider value={actions}>
            <div
              ref={canvas}
              role="region"
              aria-label="Job graph. Use Tab to reach a node, arrow keys to move between nodes, and Enter to open a branch or preview a job."
              className="graph-canvas h-[70vh] min-h-[420px] overflow-hidden rounded-2xl border border-line-strong bg-canvas md:h-[640px]"
            >
              <ReactFlow
                nodes={nodes}
                edges={graph.edges}
                onNodesChange={onNodesChange}
                nodeTypes={NODE_TYPES}
                fitView
                fitViewOptions={{ padding: 0.15, maxZoom: 1 }}
                minZoom={0.3}
                maxZoom={1.5}
                nodesDraggable={false}
                nodesConnectable={false}
                nodesFocusable={false}
                edgesFocusable={false}
                elementsSelectable={false}
                disableKeyboardA11y
                // React Flow turns pointer events off on nodes that are neither draggable nor
                // selectable unless a node handler is set; the buttons inside do the real work.
                onNodeClick={ignoreNodeClick}
                defaultEdgeOptions={{ type: 'smoothstep' }}
              >
                <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="#CBD5E1" />
                <Controls showInteractive={false} position="bottom-left" />
                <MiniMap
                  position="bottom-right"
                  pannable
                  zoomable
                  nodeColor={minimapColor}
                  nodeStrokeWidth={0}
                  nodeBorderRadius={3}
                  ariaLabel="Overview of the graph"
                  style={{ width: 160, height: 96 }}
                />
              </ReactFlow>
            </div>
          </GraphContext.Provider>
        )}
        {error ? (
          <p role="alert" className="rounded-lg bg-danger-soft px-3.5 py-2.5 text-sm text-danger">
            {error}
          </p>
        ) : null}
        <p className="text-[13px] text-muted">
          Select a job node to preview it. Group and company nodes open their branch; select one
          again to close it.
        </p>
        <div className="sr-only">
          <h2>Open branches, as a list</h2>
          <ul>
            <Outline tree={tree} id={root.id} />
          </ul>
        </div>
      </section>

      <aside
        aria-label="Selected job"
        aria-live="polite"
        className="flex min-w-0 flex-[1_1_280px] flex-col gap-3.5 rounded-2xl border border-line bg-white p-[22px]"
      >
        <span className="text-xs font-semibold text-muted">Selected job</span>
        {selected && preview && previewState === 'idle' ? (
          <>
            <h2 className="font-display text-2xl font-semibold leading-[1.2]">{preview.title}</h2>
            <p className="text-[15px] text-ink-3">
              {preview.companyName} · {preview.place}
            </p>
            <div className="flex flex-wrap gap-2 text-[13px] font-medium">
              {preview.mode ? (
                <span className="chip chip-accent !px-[9px] !py-[5px]">{preview.mode}</span>
              ) : null}
              <span className="chip !px-[9px] !py-[5px]">{preview.salary}</span>
              {preview.salaryInr ? (
                <span className="chip !px-[9px] !py-[5px]">{preview.salaryInr}</span>
              ) : null}
              {preview.level ? (
                <span className="chip !px-[9px] !py-[5px]">{preview.level}</span>
              ) : null}
            </div>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5 text-sm">
              <dt className="text-muted">Path</dt>
              <dd className="font-medium">{selected.path.join(', ') || 'Search'}</dd>
              <dt className="text-muted">Status</dt>
              <dd className="font-semibold text-accent-dark">Open, checked {preview.checked}</dd>
              <dt className="text-muted">Source</dt>
              <dd className="font-medium">{preview.source}</dd>
            </dl>
            <a href={preview.applyHref} rel="noopener" className="btn btn-primary !text-base">
              Apply on company site
            </a>
            <Link href={preview.pageHref} className="btn btn-plain">
              Open full job page
            </Link>
          </>
        ) : previewState === 'loading' ? (
          <p className="text-[15px] text-ink-3">Loading the job.</p>
        ) : previewState === 'error' ? (
          <p role="alert" className="text-[15px] text-danger">
            That job could not be loaded. It may have just closed.
          </p>
        ) : (
          <p className="text-[15px] text-ink-3">
            Nothing selected yet. Open a branch, then pick a job to see it here.
          </p>
        )}
        <hr className="w-full border-0 border-t border-line" />
        <h3 className="text-[15px] font-semibold">Why this graph helps</h3>
        <p className="text-sm leading-[1.55] text-ink-3">
          A list shows one job at a time. The graph shows which skills lead to the most roles near
          you, which companies hire for them, and how the roles at one company compare.
        </p>
      </aside>
    </div>
  );
}

export function GraphExplorer(props: GraphExplorerProps) {
  return (
    <ReactFlowProvider>
      <Explorer {...props} />
    </ReactFlowProvider>
  );
}
