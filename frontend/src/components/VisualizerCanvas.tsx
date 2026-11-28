'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  HeapObjectSnapshot,
  SerializedValue,
  SupportedLanguage,
  TraceStepSnapshot,
} from '../types/trace';

export type HeapLayoutMode = 'staggered' | 'diagonal_right' | 'horizontal' | 'vertical';

interface VisualizerCanvasProps {
  snap: TraceStepSnapshot | null;
  prevSnap: TraceStepSnapshot | null;
  language: SupportedLanguage;
  layoutMode: HeapLayoutMode;
  drawArrows: boolean;
  inlinePrimitives: boolean;
  isDarkMode: boolean;
  onLayoutModeChange: (mode: HeapLayoutMode) => void;
  onDrawArrowsChange: (val: boolean) => void;
  onInlinePrimitivesChange: (val: boolean) => void;
}

const COMPACT_ROW_LIMIT = 4;

function isTreeNodeObj(obj: HeapObjectSnapshot): boolean {
  if (!obj || obj.type !== 'instance' || !Array.isArray(obj.attrs)) return false;
  const hasLeft = obj.attrs.some((a) => a.key === 'left');
  const hasRight = obj.attrs.some((a) => a.key === 'right');
  return hasLeft && hasRight;
}

function didVarChange(
  prevSnap: TraceStepSnapshot | null,
  frameId: string,
  varName: string,
  curVal: SerializedValue
): boolean {
  if (!prevSnap) return false;
  const pf = prevSnap.frames.find((f) => f.frameId === frameId);
  if (!pf) return true;
  const pv = pf.vars.find((v) => v.name === varName);
  if (!pv) return true;
  if (pv.val.kind !== curVal.kind) return true;
  if (curVal.kind === 'ref') return pv.val.id !== curVal.id;
  return pv.val.val !== curVal.val;
}

export const VisualizerCanvas: React.FC<VisualizerCanvasProps> = ({
  snap,
  prevSnap,
  language,
  layoutMode,
  drawArrows,
  inlinePrimitives,
  isDarkMode,
  onLayoutModeChange,
  onDrawArrowsChange,
  onInlinePrimitivesChange,
}) => {
  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const framesColRef = useRef<HTMLDivElement>(null);
  const activeHeapGroupRef = useRef<HTMLDivElement>(null);

  const [hoveredRefId, setHoveredRefId] = useState<string | null>(null);
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const alignHeapWithActiveFrame = useCallback(() => {
    const framesEl = framesColRef.current;
    const heapGroupEl = activeHeapGroupRef.current;
    const canvasEl = canvasRef.current;
    if (!framesEl || !heapGroupEl || !canvasEl) return;

    const activeFrameEl = framesEl.querySelector('.frame-card.active-frame');
    if (!activeFrameEl) return;

    heapGroupEl.style.marginTop = '0px';
    const canvasRect = canvasEl.getBoundingClientRect();
    const frameRect = activeFrameEl.getBoundingClientRect();
    const heapRect = heapGroupEl.getBoundingClientRect();
    const deltaY = Math.max(0, Math.round(frameRect.top - canvasRect.top - (heapRect.top - canvasRect.top)));
    heapGroupEl.style.marginTop = `${deltaY}px`;
  }, []);

  const drawPointerArrows = useCallback(() => {
    const svg = svgRef.current;
    const container = canvasRef.current;
    const viewport = viewportRef.current;
    if (!svg || !container || !viewport) return;

    const fwdColor = isDarkMode ? '#38bdf8' : '#1d6896';
    const backColor = isDarkMode ? '#2dd4bf' : '#0d9488';
    const inactiveColor = isDarkMode ? '#475569' : '#b0b8c4';
    const activeColor = isDarkMode ? '#f87171' : '#dc2626';

    const defsHtml = `<defs>
      <marker id="ptArrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="${fwdColor}" />
      </marker>
      <marker id="ptArrowInactive" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse">
        <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="${inactiveColor}" />
      </marker>
      <marker id="ptArrowHeap" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="${fwdColor}" />
      </marker>
      <marker id="ptArrowBack" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="${backColor}" />
      </marker>
      <marker id="ptArrowActive" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
        <path d="M 0 1 L 9.5 5 L 0 9 z" fill="${activeColor}" />
      </marker>
    </defs>`;

    if (!drawArrows) {
      svg.innerHTML = defsHtml;
      return;
    }

    const containerRect = container.getBoundingClientRect();
    if (containerRect.width === 0) return;

    svg.setAttribute('width', String(Math.max(containerRect.width, viewport.scrollWidth)));
    svg.setAttribute('height', String(Math.max(containerRect.height, viewport.scrollHeight, 320)));

    const anchors = Array.from(container.querySelectorAll('.ptr-anchor'));
    const incomingByTarget = new Map<string, Array<any>>();
    const arrowSpecs: Array<any> = [];

    for (const anchor of anchors) {
      const targetId = anchor.getAttribute('data-target-heap');
      const srcKey = anchor.getAttribute('data-source-key') || '';
      const isActiveSrc = anchor.getAttribute('data-active-src') === '1';
      if (!targetId) continue;
      const targetCard = document.getElementById(`heap-obj-${targetId}`);
      if (!targetCard) continue;

      const aRect = anchor.getBoundingClientRect();
      const tRect = targetCard.getBoundingClientRect();

      const spec = {
        targetId,
        srcKey,
        isActiveSrc,
        isFromHeap: srcKey.startsWith('heap-'),
        sx: aRect.left - containerRect.left + aRect.width / 2,
        sy: aRect.top - containerRect.top + aRect.height / 2,
        tLeft: tRect.left - containerRect.left,
        tRight: tRect.right - containerRect.left,
        tTop: tRect.top - containerRect.top,
        tBottom: tRect.bottom - containerRect.top,
        tWidth: tRect.width,
        tHeight: tRect.height,
      };
      arrowSpecs.push(spec);
      if (!incomingByTarget.has(targetId)) incomingByTarget.set(targetId, []);
      incomingByTarget.get(targetId)!.push(spec);
    }

    for (const list of incomingByTarget.values()) {
      list.sort((a, b) => a.sy - b.sy);
    }

    arrowSpecs.sort((a, b) => {
      const sa = a.isFromHeap ? 2 : a.isActiveSrc ? 1 : 0;
      const sb = b.isFromHeap ? 2 : b.isActiveSrc ? 1 : 0;
      return sa - sb;
    });

    let pathsHtml = defsHtml;
    const hasHeapArrows = arrowSpecs.some((x) => x.isFromHeap);

    for (const spec of arrowSpecs) {
      const { targetId, srcKey, isActiveSrc, isFromHeap, sx, sy, tLeft, tRight, tTop, tBottom, tHeight, tWidth } = spec;
      const isHighlighted = hoveredRefId === String(targetId);
      const incomingList = incomingByTarget.get(targetId) || [spec];
      const slotIdx = incomingList.indexOf(spec);
      const slotOffset =
        incomingList.length > 1
          ? Math.min(tHeight - 6, 7 + slotIdx * Math.min(7, Math.floor((tHeight - 10) / incomingList.length)))
          : 10;

      let d = '';
      let isBackward = false;

      const isTreeChildLink = isFromHeap && (srcKey.endsWith('-attr-left') || srcKey.endsWith('-attr-right'));
      if (isTreeChildLink && tTop > sy + 6) {
        const tx = tLeft + tWidth * 0.5;
        const ty = tTop - 2;
        const dy = Math.max(18, (ty - sy) * 0.45);
        d = `M ${sx} ${sy} C ${sx} ${sy + dy}, ${tx} ${ty - dy}, ${tx} ${ty}`;
        isBackward = srcKey.endsWith('-attr-right');
      } else if (isFromHeap) {
        const dyCenter = tTop - sy;
        const dxLeft = tLeft - sx;
        if (dyCenter > 15 && dxLeft < 0) {
          const tx = tRight + 2;
          const ty = tTop + Math.min(18, tHeight * 0.55);
          d = `M ${sx} ${sy} C ${sx + 14} ${sy + (ty - sy) * 0.45}, ${tx + 18} ${ty - (ty - sy) * 0.25}, ${tx} ${ty}`;
        } else if (dyCenter < -15 && dxLeft > -30) {
          isBackward = srcKey.endsWith('-attr-prev');
          const tx = tLeft - 2;
          const ty = tTop + Math.min(20, tHeight * 0.65);
          d = `M ${sx} ${sy} C ${sx - 6} ${sy - Math.abs(sy - ty) * 0.45}, ${tx - 14} ${ty + Math.abs(sy - ty) * 0.25}, ${tx} ${ty}`;
        } else if (dyCenter < -15 && dxLeft <= -30) {
          isBackward = true;
          const tx = tRight + 2;
          const ty = tTop + Math.min(18, tHeight * 0.55);
          d = `M ${sx} ${sy} C ${sx + 14} ${sy - Math.abs(sy - ty) * 0.45}, ${tx + 18} ${ty + Math.abs(sy - ty) * 0.25}, ${tx} ${ty}`;
        } else if (tLeft > sx + 14) {
          const tx = tLeft - 2;
          const ty = tTop + slotOffset;
          const dx = Math.max(24, (tx - sx) * 0.42);
          d = `M ${sx} ${sy} C ${sx + dx} ${sy}, ${tx - dx} ${ty}, ${tx} ${ty}`;
        } else if (tRight < sx - 14) {
          isBackward = true;
          const tx = tRight + 2;
          const ty = tBottom - 8;
          const arcDrop = Math.max(18, Math.min(34, Math.abs(sx - tx) * 0.18));
          d = `M ${sx} ${sy} C ${sx - 14} ${sy + arcDrop}, ${tx + 18} ${ty + arcDrop}, ${tx} ${ty}`;
        } else {
          const tx = tLeft - 2;
          const ty = tTop + slotOffset;
          d = `M ${sx} ${sy} C ${sx - 28} ${sy}, ${tx - 28} ${ty}, ${tx} ${ty}`;
        }
      } else {
        const tx = tLeft - 2;
        const ty = tTop + slotOffset;
        const midX = (sx + tx) * 0.5;
        const midY = (sy + ty) * 0.5 + (ty > sy + 30 ? 8 : 0);
        d = `M ${sx} ${sy} Q ${midX} ${midY}, ${tx} ${ty}`;
      }

      let stroke = fwdColor;
      let marker = 'url(#ptArrow)';
      let strokeWidth = '1.45';
      let opacity = '0.94';

      const isGlobalFrameSrc = srcKey.startsWith('frame-global-');
      if (isHighlighted) {
        stroke = activeColor;
        marker = 'url(#ptArrowActive)';
        strokeWidth = '2.2';
        opacity = '1';
      } else if (isFromHeap) {
        stroke = isBackward ? backColor : fwdColor;
        marker = isBackward ? 'url(#ptArrowBack)' : 'url(#ptArrowHeap)';
        strokeWidth = '1.55';
        opacity = '0.98';
      } else if (!isActiveSrc || (isGlobalFrameSrc && hasHeapArrows && arrowSpecs.length > 6)) {
        stroke = inactiveColor;
        marker = 'url(#ptArrowInactive)';
        strokeWidth = '1.0';
        opacity = '0.24';
      }

      pathsHtml += `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-opacity="${opacity}" marker-end="${marker}" />`;
    }

    svg.innerHTML = pathsHtml;
  }, [drawArrows, hoveredRefId, isDarkMode]);

  useEffect(() => {
    const id = requestAnimationFrame(() => {
      alignHeapWithActiveFrame();
      drawPointerArrows();
    });
    return () => cancelAnimationFrame(id);
  }, [snap, layoutMode, drawArrows, inlinePrimitives, isDarkMode, hoveredRefId, expandedKeys, alignHeapWithActiveFrame, drawPointerArrows]);

  useEffect(() => {
    const onResize = () => {
      requestAnimationFrame(() => {
        alignHeapWithActiveFrame();
        drawPointerArrows();
      });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [alignHeapWithActiveFrame, drawPointerArrows]);

  const renderVal = (valObj: SerializedValue | undefined, sourceKey: string, isActiveSource = true) => {
    if (!valObj) return <span className="text-slate-500 mono">None</span>;
    if (valObj.kind === 'none') {
      return <span className="text-slate-500 mono">{valObj.val ?? 'None'}</span>;
    }
    if (valObj.kind === 'bool') {
      return <span className="font-semibold mono text-slate-900">{valObj.val}</span>;
    }
    if (valObj.kind === 'num') {
      return <span className="mono text-slate-900">{valObj.val}</span>;
    }
    if (valObj.kind === 'func') {
      const full = String(valObj.val ?? '');
      const isExp = !!expandedKeys[sourceKey];
      if (full.length > 14) {
        return (
          <span
            className="text-purple-700 dark:text-purple-300 mono cursor-pointer underline decoration-dotted"
            onClick={() => toggleExpand(sourceKey)}
            title={full}
          >
            {isExp ? full : full.slice(0, 11) + '…'}
          </span>
        );
      }
      return <span className="text-purple-700 dark:text-purple-300 mono">{full}</span>;
    }
    if (valObj.kind === 'str') {
      const raw = String(valObj.val ?? '');
      const isExp = !!expandedKeys[sourceKey];
      if (raw.length > 16 && sourceKey.startsWith('frame-')) {
        return (
          <span
            className="text-amber-900 dark:text-amber-300 mono cursor-pointer underline decoration-dotted"
            onClick={() => toggleExpand(sourceKey)}
            title={`'${raw}'`}
          >
            {isExp ? `'${raw}'` : `'${raw.slice(0, 12)}…'`}
          </span>
        );
      }
      return <span className="text-amber-900 dark:text-amber-300 mono">&apos;{raw}&apos;</span>;
    }
    if (valObj.kind === 'ref' && valObj.id !== undefined) {
      if (drawArrows) {
        return (
          <span
            className="ptr-anchor"
            data-target-heap={valObj.id}
            data-source-key={sourceKey}
            data-active-src={isActiveSource ? '1' : '0'}
            title={`Pointer to id${valObj.id}`}
            onMouseEnter={() => setHoveredRefId(String(valObj.id))}
            onMouseLeave={() => setHoveredRefId(null)}
          />
        );
      }
      return (
        <span className="px-1 rounded bg-blue-100 text-blue-800 font-bold text-[10.5px] mono">
          id{valObj.id}
        </span>
      );
    }
    return <span className="mono">{String(valObj.val ?? '')}</span>;
  };

  const renderHeapCard = (
    obj: HeapObjectSnapshot,
    staggerIdx = 0,
    mode: HeapLayoutMode = 'staggered',
    totalCount = 1
  ) => {
    const id = obj.id;
    const isHighlighted = hoveredRefId === String(id);
    const cardExpandKey = `card-expand-${id}`;
    const isCardExpanded = !!expandedKeys[cardExpandKey];

    let marginLeft = 0;
    if (mode === 'staggered' && totalCount > 1) {
      marginLeft = 140 + Math.max(0, totalCount - 1 - staggerIdx) * 58;
    } else if (mode === 'diagonal_right' && totalCount > 1) {
      marginLeft = 40 + staggerIdx * 64;
    }

    if (obj.type === 'list' || obj.type === 'tuple' || obj.type === 'set') {
      const elements = obj.elements || [];
      const seqLabel =
        obj.subType ||
        (obj.type === 'list'
          ? language === 'python'
            ? 'list'
            : language === 'go'
              ? 'slice'
              : language === 'rust'
                ? 'Vec / array'
                : 'array'
          : obj.type);
      return (
        <div key={id} className="heap-obj-wrapper" style={marginLeft ? { marginLeft } : undefined}>
          <div className="heap-type-label">
            <span>{seqLabel}</span>
          </div>
          <div
            className={`heap-obj-card heap-${obj.type} ${isHighlighted ? 'highlight-target' : ''}`}
            id={`heap-obj-${id}`}
            data-heap-id={id}
          >
            <div className="array-cells-wrap">
              {elements.length === 0 ? (
                <div className="px-2 py-1 text-[11px] text-slate-500 italic mono">empty</div>
              ) : (
                elements.map((el, idx) => (
                  <div key={idx} className="array-cell">
                    {obj.type !== 'set' && <div className="array-cell-idx mono">{idx}</div>}
                    <div className="array-cell-val mono">{renderVal(el, `heap-${id}-idx-${idx}`, true)}</div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      );
    }

    if (obj.type === 'dict') {
      const entries = obj.entries || [];
      const visibleEntries = isCardExpanded ? entries : entries.slice(0, COMPACT_ROW_LIMIT);
      const hiddenCount = entries.length - visibleEntries.length;
      const dictLabel =
        obj.subType ||
        (language === 'python'
          ? 'dict'
          : language === 'go'
            ? 'map'
            : language === 'rust'
              ? 'HashMap'
              : language === 'javascript'
                ? 'Object'
                : 'Map');
      return (
        <div key={id} className="heap-obj-wrapper" style={marginLeft ? { marginLeft } : undefined}>
          <div className="heap-type-label">
            <span>{dictLabel}</span>
          </div>
          <div
            className={`heap-obj-card heap-dict ${isHighlighted ? 'highlight-target' : ''}`}
            id={`heap-obj-${id}`}
            data-heap-id={id}
          >
            <table className="pt-obj-table">
              <tbody>
                {entries.length === 0 ? (
                  <tr>
                    <td className="pt-attr-key italic text-slate-400">empty</td>
                  </tr>
                ) : (
                  <>
                    {visibleEntries.map((en, idx) => (
                      <tr key={idx}>
                        <td className="pt-attr-key mono">{renderVal(en.key, `heap-${id}-dk-${idx}`, true)}</td>
                        <td className="pt-attr-val mono">{renderVal(en.val, `heap-${id}-dv-${idx}`, true)}</td>
                      </tr>
                    ))}
                    {entries.length > COMPACT_ROW_LIMIT && (
                      <tr>
                        <td
                          colSpan={2}
                          onClick={() => toggleExpand(cardExpandKey)}
                          className="px-2 py-0.5 text-[10px] font-semibold text-blue-400 hover:text-blue-300 cursor-pointer text-center mono"
                        >
                          {isCardExpanded ? '▲ Show less' : `▼ +${hiddenCount} more`}
                        </td>
                      </tr>
                    )}
                  </>
                )}
              </tbody>
            </table>
          </div>
        </div>
      );
    }

    if (obj.type === 'instance') {
      const attrs = obj.attrs || [];
      const visibleAttrs = isCardExpanded ? attrs : attrs.slice(0, COMPACT_ROW_LIMIT);
      const hiddenCount = attrs.length - visibleAttrs.length;
      const title =
        language === 'c' || language === 'go' || language === 'rust'
          ? `struct ${obj.className || 'Object'}`
          : `${obj.className || 'Object'} instance`;
      return (
        <div key={id} className="heap-obj-wrapper" style={marginLeft ? { marginLeft } : undefined}>
          <div className="heap-type-label">
            <span>{title}</span>
          </div>
          <div
            className={`heap-obj-card heap-instance ${isHighlighted ? 'highlight-target' : ''}`}
            id={`heap-obj-${id}`}
            data-heap-id={id}
          >
            <table className="pt-obj-table">
              <tbody>
                {attrs.length === 0 ? (
                  <tr>
                    <td className="pt-attr-key italic text-slate-400">empty</td>
                  </tr>
                ) : (
                  <>
                    {visibleAttrs.map((attr) => (
                      <tr key={attr.key}>
                        <td className="pt-attr-key mono">{attr.key}</td>
                        <td className="pt-attr-val mono">{renderVal(attr.val, `heap-${id}-attr-${attr.key}`, true)}</td>
                      </tr>
                    ))}
                    {attrs.length > COMPACT_ROW_LIMIT && (
                      <tr>
                        <td
                          colSpan={2}
                          onClick={() => toggleExpand(cardExpandKey)}
                          className="px-2 py-0.5 text-[10px] font-semibold text-blue-400 hover:text-blue-300 cursor-pointer text-center mono"
                        >
                          {isCardExpanded ? '▲ Show less' : `▼ +${hiddenCount} more`}
                        </td>
                      </tr>
                    )}
                  </>
                )}
              </tbody>
            </table>
          </div>
        </div>
      );
    }

    if (obj.type === 'class') {
      const methods = obj.methods || [];
      return (
        <div key={id} className="heap-obj-wrapper">
          <div className="heap-type-label">
            <span>{obj.name} class</span>
          </div>
          <div
            className={`heap-obj-card px-2.5 py-1 text-xs mono cursor-pointer ${isHighlighted ? 'highlight-target' : ''}`}
            id={`heap-obj-${id}`}
            data-heap-id={id}
            onClick={() => methods.length > 0 && toggleExpand(cardExpandKey)}
            title="Click to inspect class methods"
          >
            {!isCardExpanded ? (
              <span className="text-slate-400">
                {obj.name} {methods.length > 0 ? `(${methods.length} methods ▾)` : ''}
              </span>
            ) : (
              <table className="pt-obj-table">
                <tbody>
                  {methods.map((m) => (
                    <tr key={m.name}>
                      <td className="pt-attr-key mono">{m.name}</td>
                      <td className="pt-attr-val mono text-left">{m.sig}</td>
                    </tr>
                  ))}
                  <tr>
                    <td colSpan={2} className="text-[10px] text-blue-400 text-center pt-0.5">
                      ▲ Collapse
                    </td>
                  </tr>
                </tbody>
              </table>
            )}
          </div>
        </div>
      );
    }

    if (obj.type === 'function') {
      return (
        <div key={id} className="heap-obj-wrapper">
          <div className="heap-type-label">
            <span>function</span>
          </div>
          <div
            className={`heap-obj-card px-2.5 py-1 text-xs mono ${isHighlighted ? 'highlight-target' : ''}`}
            id={`heap-obj-${id}`}
            data-heap-id={id}
          >
            {obj.signature || obj.name}
          </div>
        </div>
      );
    }

    if (obj.type === 'module') {
      return (
        <div key={id} className="heap-obj-wrapper">
          <div className="heap-type-label">
            <span>module</span>
          </div>
          <div
            className={`heap-obj-card px-2 py-1 text-xs mono ${isHighlighted ? 'highlight-target' : ''}`}
            id={`heap-obj-${id}`}
            data-heap-id={id}
          >
            {obj.name}
          </div>
        </div>
      );
    }

    return null;
  };

  const renderBinaryTreeCanvas = (chainNodes: HeapObjectSnapshot[]) => {
    const treeSet = new Set(chainNodes.map((o) => o.id));
    const leftChildOf = new Map<number, number>();
    const rightChildOf = new Map<number, number>();
    const hasParent = new Set<number>();

    for (const o of chainNodes) {
      const lAttr = o.attrs?.find((a) => a.key === 'left');
      const rAttr = o.attrs?.find((a) => a.key === 'right');
      if (lAttr?.val.kind === 'ref' && lAttr.val.id !== undefined && treeSet.has(lAttr.val.id) && lAttr.val.id !== o.id) {
        leftChildOf.set(o.id, lAttr.val.id);
        hasParent.add(lAttr.val.id);
      }
      if (rAttr?.val.kind === 'ref' && rAttr.val.id !== undefined && treeSet.has(rAttr.val.id) && rAttr.val.id !== o.id) {
        rightChildOf.set(o.id, rAttr.val.id);
        hasParent.add(rAttr.val.id);
      }
    }

    const roots = chainNodes.filter((o) => !hasParent.has(o.id)).map((o) => o.id);
    if (roots.length === 0 && chainNodes.length > 0) roots.push(chainNodes[0].id);

    const NODE_W = 102;
    const EMPTY_W = 52;
    const H_GAP = 22;
    const LEVEL_H = 88;

    const spanMap = new Map<number, number>();
    const leftSpanMap = new Map<number, number>();
    const visited = new Set<number>();

    const computeSpan = (uId: number): number => {
      if (visited.has(uId)) return 0;
      visited.add(uId);
      const lId = leftChildOf.get(uId);
      const rId = rightChildOf.get(uId);
      if (!lId && !rId) {
        spanMap.set(uId, NODE_W);
        leftSpanMap.set(uId, NODE_W / 2);
        return NODE_W;
      }
      const lSpan = lId ? computeSpan(lId) : EMPTY_W;
      const rSpan = rId ? computeSpan(rId) : EMPTY_W;
      leftSpanMap.set(uId, lSpan);
      const total = Math.max(NODE_W, lSpan + H_GAP + rSpan);
      spanMap.set(uId, total);
      return total;
    };

    const coords = new Map<number, { cx: number; topY: number }>();
    const placed = new Set<number>();
    let maxRightX = 0;
    let maxBottomY = 0;

    const assignCoords = (uId: number, leftEdgeX: number, depth: number) => {
      if (placed.has(uId)) return;
      placed.add(uId);
      const lId = leftChildOf.get(uId);
      const rId = rightChildOf.get(uId);
      const span = spanMap.get(uId) || NODE_W;
      const lSpan = leftSpanMap.get(uId) || NODE_W / 2;
      let cx: number;
      if (!lId && !rId) {
        cx = leftEdgeX + span / 2;
      } else {
        const splitX = leftEdgeX + lSpan + H_GAP / 2;
        cx = splitX;
        if (lId) assignCoords(lId, splitX - H_GAP / 2 - lSpan, depth + 1);
        if (rId) assignCoords(rId, splitX + H_GAP / 2, depth + 1);
      }
      const topY = depth * LEVEL_H;
      coords.set(uId, { cx, topY });
      maxRightX = Math.max(maxRightX, cx + NODE_W / 2);
      maxBottomY = Math.max(maxBottomY, topY + 68);
    };

    let offsetX = 24;
    for (const rId of roots) {
      if (placed.has(rId)) continue;
      const w = computeSpan(rId);
      assignCoords(rId, offsetX, 0);
      offsetX += w + 36;
    }

    return (
      <div
        className="heap-tree-canvas"
        style={{ width: Math.max(320, Math.round(maxRightX + 24)), height: Math.max(90, Math.round(maxBottomY + 12)) }}
      >
        {chainNodes.map((o) => {
          const c = coords.get(o.id) || { cx: 60, topY: 0 };
          const leftAttr = o.attrs?.find((a) => a.key === 'left');
          const rightAttr = o.attrs?.find((a) => a.key === 'right');
          const dataAttrs = (o.attrs || []).filter((a) => a.key !== 'left' && a.key !== 'right');
          const isHighlighted = hoveredRefId === String(o.id);
          return (
            <div
              key={o.id}
              className="heap-obj-wrapper heap-tree-node-pos"
              style={{ left: Math.round(c.cx), top: Math.round(c.topY) }}
            >
              <div className="heap-type-label justify-center">
                <span>{o.className}</span>
              </div>
              <div
                className={`heap-obj-card pt-tree-card ${isHighlighted ? 'highlight-target' : ''}`}
                id={`heap-obj-${o.id}`}
                data-heap-id={o.id}
              >
                <div className="pt-tree-val-row mono">
                  {dataAttrs.length === 0
                    ? 'Node'
                    : dataAttrs.map((a, i) => (
                      <React.Fragment key={a.key}>
                        {i > 0 && ' · '}
                        {a.key}: {renderVal(a.val, `heap-${o.id}-attr-${a.key}`, true)}
                      </React.Fragment>
                    ))}
                </div>
                <div className="pt-tree-children-row mono">
                  <div className="pt-tree-branch-cell">
                    L:{leftAttr ? renderVal(leftAttr.val, `heap-${o.id}-attr-left`, true) : <span className="text-slate-400">None</span>}
                  </div>
                  <div className="pt-tree-branch-cell">
                    R:{rightAttr ? renderVal(rightAttr.val, `heap-${o.id}-attr-right`, true) : <span className="text-slate-400">None</span>}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const stableHeapIds = snap ? [...snap.heapOrder].sort((a, b) => a - b) : [];
  const defsGroup: HeapObjectSnapshot[] = [];
  const containersGroup: HeapObjectSnapshot[] = [];
  const chainNodes: HeapObjectSnapshot[] = [];

  if (snap) {
    const classCounts: Record<string, number> = {};
    const nodeClasses = new Set<string>();
    for (const id of stableHeapIds) {
      const o = snap.heap[String(id)];
      if (o && o.type === 'instance' && o.className) {
        classCounts[o.className] = (classCounts[o.className] || 0) + 1;
        if (/node/i.test(o.className)) nodeClasses.add(o.className);
        for (const attr of o.attrs || []) {
          if (['next', 'prev', 'left', 'right', 'next_node', 'prev_node'].includes(attr.key)) {
            nodeClasses.add(o.className);
          }
        }
      }
    }
    for (const id of stableHeapIds) {
      const o = snap.heap[String(id)];
      if (!o) continue;
      if (o.type === 'class' || o.type === 'function' || o.type === 'module') {
        defsGroup.push(o);
      } else if (o.type === 'instance' && o.className && (nodeClasses.has(o.className) || classCounts[o.className] > 1)) {
        chainNodes.push(o);
      } else {
        containersGroup.push(o);
      }
    }
  }

  const isTree = chainNodes.some(isTreeNodeObj) && layoutMode !== 'vertical' && layoutMode !== 'horizontal';
  const isDiag = layoutMode === 'staggered' || layoutMode === 'diagonal_right';

  return (
    <div className="bg-white rounded-lg border border-slate-300 shadow-sm flex-1 min-h-0 flex flex-col overflow-hidden">
      {/* Visualizer Toolbar */}
      <div className="px-3 py-1.5 bg-slate-100 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px] flex-shrink-0">
        <div className="flex items-center gap-3">
          <span className="font-bold text-slate-800 uppercase tracking-wider text-[10.5px]">
            Frames &amp; Objects (Heap)
          </span>
          <span className="text-[10.5px] text-slate-500 mono">
            {snap ? `${snap.frames.length} frame${snap.frames.length === 1 ? '' : 's'} · ${snap.heapOrder.length} object${snap.heapOrder.length === 1 ? '' : 's'}` : '0 frames · 0 objects'}
          </span>
        </div>
        <div className="flex items-center gap-2.5">
          <div className="flex items-center gap-1">
            <label htmlFor="heapLayoutSelect" className="text-[10.5px] text-slate-600 font-medium">
              Node Order:
            </label>
            <select
              id="heapLayoutSelect"
              value={layoutMode}
              onChange={(e) => onLayoutModeChange(e.target.value as HeapLayoutMode)}
              className="text-[10.5px] font-semibold bg-white border border-slate-300 rounded px-1.5 py-0.5 text-slate-800 focus:outline-none"
            >
              <option value="staggered">Auto (2D Tree for Trees / Diagonal for Lists)</option>
              <option value="diagonal_right">Diagonal Down-Right (\)</option>
              <option value="horizontal">Horizontal Row (A ➔ B ➔ C)</option>
              <option value="vertical">Compact Vertical</option>
            </select>
          </div>
          <label className="inline-flex items-center gap-1 cursor-pointer text-[10.5px] font-medium text-slate-700">
            <input
              type="checkbox"
              checked={drawArrows}
              onChange={(e) => onDrawArrowsChange(e.target.checked)}
              className="rounded text-blue-600 focus:ring-0"
            />
            <span>Arrows</span>
          </label>
          <label className="inline-flex items-center gap-1 cursor-pointer text-[10.5px] font-medium text-slate-700">
            <input
              type="checkbox"
              checked={inlinePrimitives}
              onChange={(e) => onInlinePrimitivesChange(e.target.checked)}
              className="rounded text-blue-600 focus:ring-0"
            />
            <span>Inline Primitives</span>
          </label>
        </div>
      </div>

      {/* Scrollable Viewport */}
      <div id="vizScrollViewport" ref={viewportRef} onScroll={() => requestAnimationFrame(drawPointerArrows)}>
        <div id="vizCanvasContainer" ref={canvasRef}>
          <svg id="pointerSvgOverlay" ref={svgRef} />

          {/* Left Sub-Column: Frames */}
          <div className="frames-col-wrap">
            <div className="col-section-title">
              <span>Frames</span>
            </div>
            <div ref={framesColRef} className="flex flex-col items-start">
              {!snap || snap.frames.length === 0 ? (
                <div className="p-3 rounded border border-dashed border-slate-300 text-xs text-slate-400">
                  No active frames. Click ▶ Visualize.
                </div>
              ) : (
                snap.frames.map((frame) => {
                  const cls = frame.isActive
                    ? 'frame-card active-frame'
                    : frame.isExitedParent
                      ? 'frame-card exited-parent-frame'
                      : 'frame-card';
                  return (
                    <div key={frame.frameId} className={cls} id={`frame-box-${frame.frameId}`}>
                      <div className="frame-header" title={frame.funcName}>
                        <span className="mono">
                          {frame.isGlobal ? frame.funcName : frame.funcName.split('.').pop()}
                        </span>
                        {frame.parentFrameId && (
                          <span className="text-[9.5px] text-purple-800 mono">[{frame.parentFrameId}]</span>
                        )}
                      </div>
                      <div>
                        {frame.vars.length === 0 && !frame.returnVal ? (
                          <div className="px-2 py-1 text-[10.5px] text-slate-400 italic">empty</div>
                        ) : (
                          frame.vars.map((v) => {
                            const changed = didVarChange(prevSnap, frame.frameId, v.name, v.val);
                            return (
                              <div key={v.name} className="var-row">
                                <div className="var-name-cell mono">{v.name}</div>
                                <div className={`var-val-cell ${changed ? 'changed-flash' : ''}`}>
                                  {renderVal(v.val, `frame-${frame.frameId}-var-${v.name}`, frame.isActive)}
                                </div>
                              </div>
                            );
                          })
                        )}
                        {frame.returnVal && (
                          <div className="var-row bg-rose-50">
                            <div className="var-name-cell mono text-rose-700 font-bold">Return</div>
                            <div className="var-val-cell bg-rose-50">
                              {renderVal(frame.returnVal, `frame-${frame.frameId}-return`, true)}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Right Sub-Column: Objects (Heap) */}
          <div className="objects-col-wrap">
            <div className="col-section-title">
              <span>Objects</span>
            </div>
            <div className="flex flex-col items-start">
              {!snap || snap.heapOrder.length === 0 ? (
                <div className="p-4 rounded border border-dashed border-slate-300 text-xs text-slate-400">
                  No heap objects allocated at this step.
                </div>
              ) : (
                <>
                  {defsGroup.length > 0 && (
                    <div className="heap-defs-stack">
                      {defsGroup.map((o) => renderHeapCard(o, 0, 'vertical', 1))}
                    </div>
                  )}
                  <div ref={activeHeapGroupRef} className="w-full">
                    {containersGroup.length > 0 && (
                      <div className="heap-section-group">
                        {containersGroup.map((o) => renderHeapCard(o, 0, 'vertical', 1))}
                      </div>
                    )}
                    {chainNodes.length > 0 &&
                      (isTree ? (
                        renderBinaryTreeCanvas(chainNodes)
                      ) : (
                        <div
                          className={
                            isDiag
                              ? 'heap-diagonal-staircase'
                              : layoutMode === 'vertical'
                                ? 'flex flex-col gap-3'
                                : 'heap-chain-row'
                          }
                        >
                          {chainNodes.map((o, idx) => renderHeapCard(o, idx, layoutMode, chainNodes.length))}
                        </div>
                      ))}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};