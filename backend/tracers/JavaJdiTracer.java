import com.sun.jdi.*;
import com.sun.jdi.connect.*;
import com.sun.jdi.event.*;
import com.sun.jdi.request.*;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;

/**
 * Code-D-Buggy Native Java JDI Execution Tracer.
 * - Unwraps PriorityQueue, TreeMap, TreeSet, ArrayList, LinkedList, ArrayDeque,
 * HashSet, and HashMap into clean Python-style heap structures (no internal
 * null arrays).
 * - Starts 5.0s execution TLE timer ONLY when main() starts running.
 * - Launches target JVM with -Xmx64m -XX:MaxMetaspaceSize=48m -XX:+UseSerialGC.
 */
public class JavaJdiTracer {
    private static final int MAX_DEPTH = 5;
    private static final int MAX_HEAP = 250;
    private static final long MAX_EXEC_MS = 5000L;

    private static final Map<Long, Integer> uniqueIdToHeapId = new HashMap<>();
    private static int nextHeapId = 1;

    private static int getHeapId(long uid) {
        return uniqueIdToHeapId.computeIfAbsent(uid, k -> nextHeapId++);
    }

    private static String esc(String s) {
        if (s == null)
            return "";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '\\':
                    sb.append("\\\\");
                    break;
                case '"':
                    sb.append("\\\"");
                    break;
                case '\n':
                    sb.append("\\n");
                    break;
                case '\r':
                    sb.append("\\r");
                    break;
                case '\t':
                    sb.append("\\t");
                    break;
                default:
                    if (c < 0x20)
                        sb.append(String.format("\\u%04x", (int) c));
                    else
                        sb.append(c);
            }
        }
        return sb.toString();
    }

    private static Value getFieldVal(ObjectReference obj, String fieldName) {
        Field f = obj.referenceType().fieldByName(fieldName);
        return (f != null) ? obj.getValue(f) : null;
    }

    private static String serializeValue(Value v, Map<Integer, String> snapHeap, List<Integer> heapOrder,
            Set<Integer> seen, int depth) {
        if (v == null)
            return "{\"kind\":\"none\",\"val\":\"null\"}";
        if (v instanceof BooleanValue)
            return "{\"kind\":\"bool\",\"val\":\"" + ((BooleanValue) v).value() + "\"}";
        if (v instanceof IntegerValue || v instanceof LongValue || v instanceof ShortValue
                || v instanceof ByteValue || v instanceof FloatValue || v instanceof DoubleValue) {
            return "{\"kind\":\"num\",\"val\":\"" + esc(v.toString()) + "\"}";
        }
        if (v instanceof CharValue)
            return "{\"kind\":\"str\",\"val\":\"" + esc(String.valueOf(((CharValue) v).value())) + "\"}";
        if (v instanceof StringReference) {
            String s = ((StringReference) v).value();
            if (s.length() > 300)
                s = s.substring(0, 300) + "…";
            return "{\"kind\":\"str\",\"val\":\"" + esc(s) + "\"}";
        }
        if (v instanceof ObjectReference) {
            ObjectReference obj = (ObjectReference) v;
            ReferenceType rt = obj.referenceType();
            String fullClsName = rt.name();

            // Unwrap boxed primitives cleanly
            if (fullClsName.startsWith("java.lang.") && Set.of(
                    "java.lang.Integer", "java.lang.Long", "java.lang.Short",
                    "java.lang.Byte", "java.lang.Float", "java.lang.Double",
                    "java.lang.Boolean", "java.lang.Character").contains(fullClsName)) {
                Value inner = getFieldVal(obj, "value");
                if (inner != null)
                    return serializeValue(inner, snapHeap, heapOrder, seen, depth);
            }

            if (depth > MAX_DEPTH || seen.size() >= MAX_HEAP) {
                return "{\"kind\":\"str\",\"val\":\"" + esc(fullClsName) + "\"}";
            }

            int hid = getHeapId(obj.uniqueID());
            if (!seen.contains(hid)) {
                seen.add(hid);
                heapOrder.add(hid);
                String shortName = fullClsName.contains(".")
                        ? fullClsName.substring(fullClsName.lastIndexOf('.') + 1)
                        : fullClsName;

                if (obj instanceof ArrayReference) {
                    ArrayReference arr = (ArrayReference) obj;
                    StringBuilder els = new StringBuilder("[");
                    int lim = Math.min(arr.length(), 100);
                    for (int i = 0; i < lim; i++) {
                        if (i > 0)
                            els.append(",");
                        els.append(serializeValue(arr.getValue(i), snapHeap, heapOrder, seen, depth + 1));
                    }
                    els.append("]");
                    snapHeap.put(hid,
                            "{\"id\":" + hid + ",\"type\":\"list\",\"subType\":\"array\",\"elements\":" + els + "}");
                }
                // 1. ArrayList / Vector / Stack -> slice elementData[0..size)
                else if (fullClsName.equals("java.util.ArrayList") || fullClsName.equals("java.util.Vector")
                        || fullClsName.equals("java.util.Stack")) {
                    Value szVal = getFieldVal(obj, "size");
                    Value dataVal = getFieldVal(obj, "elementData");
                    int size = (szVal instanceof IntegerValue) ? ((IntegerValue) szVal).value() : 0;
                    StringBuilder els = new StringBuilder("[");
                    if (dataVal instanceof ArrayReference) {
                        ArrayReference arr = (ArrayReference) dataVal;
                        int lim = Math.min(size, Math.min(arr.length(), 100));
                        for (int i = 0; i < lim; i++) {
                            if (i > 0)
                                els.append(",");
                            els.append(serializeValue(arr.getValue(i), snapHeap, heapOrder, seen, depth + 1));
                        }
                    }
                    els.append("]");
                    snapHeap.put(hid, "{\"id\":" + hid + ",\"type\":\"list\",\"subType\":\"" + esc(shortName)
                            + "\",\"elements\":" + els + "}");
                }
                // 2. PriorityQueue -> slice internal queue[0..size) cleanly (eliminates
                // trailing nulls!)
                else if (fullClsName.equals("java.util.PriorityQueue")) {
                    Value szVal = getFieldVal(obj, "size");
                    Value qVal = getFieldVal(obj, "queue");
                    int size = (szVal instanceof IntegerValue) ? ((IntegerValue) szVal).value() : 0;
                    StringBuilder els = new StringBuilder("[");
                    if (qVal instanceof ArrayReference) {
                        ArrayReference arr = (ArrayReference) qVal;
                        int lim = Math.min(size, Math.min(arr.length(), 100));
                        for (int i = 0; i < lim; i++) {
                            if (i > 0)
                                els.append(",");
                            els.append(serializeValue(arr.getValue(i), snapHeap, heapOrder, seen, depth + 1));
                        }
                    }
                    els.append("]");
                    snapHeap.put(hid, "{\"id\":" + hid
                            + ",\"type\":\"list\",\"subType\":\"PriorityQueue\",\"elements\":" + els + "}");
                }
                // 3. LinkedList -> walk Node.first -> next cleanly
                else if (fullClsName.equals("java.util.LinkedList")) {
                    StringBuilder els = new StringBuilder("[");
                    Value curr = getFieldVal(obj, "first");
                    int count = 0;
                    while (curr instanceof ObjectReference && count < 100) {
                        ObjectReference node = (ObjectReference) curr;
                        if (count > 0)
                            els.append(",");
                        els.append(serializeValue(getFieldVal(node, "item"), snapHeap, heapOrder, seen, depth + 1));
                        curr = getFieldVal(node, "next");
                        count++;
                    }
                    els.append("]");
                    snapHeap.put(hid, "{\"id\":" + hid + ",\"type\":\"list\",\"subType\":\"LinkedList\",\"elements\":"
                            + els + "}");
                }
                // 4. ArrayDeque -> read circular buffer from head to tail
                else if (fullClsName.equals("java.util.ArrayDeque")) {
                    StringBuilder els = new StringBuilder("[");
                    Value elemsVal = getFieldVal(obj, "elements");
                    Value headVal = getFieldVal(obj, "head");
                    Value tailVal = getFieldVal(obj, "tail");
                    if (elemsVal instanceof ArrayReference && headVal instanceof IntegerValue
                            && tailVal instanceof IntegerValue) {
                        ArrayReference arr = (ArrayReference) elemsVal;
                        int head = ((IntegerValue) headVal).value();
                        int tail = ((IntegerValue) tailVal).value();
                        int cap = arr.length();
                        int count = 0;
                        for (int i = head; i != tail && count < 100; i = (i + 1) % cap) {
                            if (count > 0)
                                els.append(",");
                            els.append(serializeValue(arr.getValue(i), snapHeap, heapOrder, seen, depth + 1));
                            count++;
                        }
                    }
                    els.append("]");
                    snapHeap.put(hid, "{\"id\":" + hid + ",\"type\":\"list\",\"subType\":\"ArrayDeque\",\"elements\":"
                            + els + "}");
                }
                // 5. HashSet / LinkedHashSet -> extract keys from backing HashMap
                else if (fullClsName.equals("java.util.HashSet") || fullClsName.equals("java.util.LinkedHashSet")) {
                    StringBuilder els = new StringBuilder("[");
                    Value mapVal = getFieldVal(obj, "map");
                    if (mapVal instanceof ObjectReference) {
                        appendMapEntries((ObjectReference) mapVal, els, true, snapHeap, heapOrder, seen, depth + 1);
                    }
                    els.append("]");
                    snapHeap.put(hid, "{\"id\":" + hid + ",\"type\":\"set\",\"subType\":\"" + esc(shortName)
                            + "\",\"elements\":" + els + "}");
                }
                // 6. TreeSet -> walk backing TreeMap in-order
                else if (fullClsName.equals("java.util.TreeSet")) {
                    StringBuilder els = new StringBuilder("[");
                    Value mVal = getFieldVal(obj, "m");
                    if (mVal instanceof ObjectReference) {
                        Value rootVal = getFieldVal((ObjectReference) mVal, "root");
                        int[] cnt = new int[] { 0 };
                        appendTreeMapEntries(rootVal, els, true, cnt, snapHeap, heapOrder, seen, depth + 1);
                    }
                    els.append("]");
                    snapHeap.put(hid,
                            "{\"id\":" + hid + ",\"type\":\"set\",\"subType\":\"TreeSet\",\"elements\":" + els + "}");
                }
                // 7. HashMap / LinkedHashMap -> extract key/val pairs from table buckets
                else if (fullClsName.equals("java.util.HashMap") || fullClsName.equals("java.util.LinkedHashMap")) {
                    StringBuilder entries = new StringBuilder("[");
                    appendMapEntries(obj, entries, false, snapHeap, heapOrder, seen, depth + 1);
                    entries.append("]");
                    snapHeap.put(hid, "{\"id\":" + hid + ",\"type\":\"dict\",\"subType\":\"" + esc(shortName)
                            + "\",\"entries\":" + entries + "}");
                }
                // 8. TreeMap -> walk red-black tree in-order cleanly
                else if (fullClsName.equals("java.util.TreeMap")) {
                    StringBuilder entries = new StringBuilder("[");
                    Value rootVal = getFieldVal(obj, "root");
                    int[] cnt = new int[] { 0 };
                    appendTreeMapEntries(rootVal, entries, false, cnt, snapHeap, heapOrder, seen, depth + 1);
                    entries.append("]");
                    snapHeap.put(hid, "{\"id\":" + hid + ",\"type\":\"dict\",\"subType\":\"TreeMap\",\"entries\":"
                            + entries + "}");
                }
                // 9. Standard user classes / structs
                else {
                    StringBuilder attrs = new StringBuilder("[");
                    boolean first = true;
                    for (Field f : rt.allFields()) {
                        if (f.isStatic() || f.isSynthetic())
                            continue;
                        Value fv = obj.getValue(f);
                        if (!first)
                            attrs.append(",");
                        first = false;
                        attrs.append("{\"key\":\"").append(esc(f.name())).append("\",\"val\":")
                                .append(serializeValue(fv, snapHeap, heapOrder, seen, depth + 1)).append("}");
                    }
                    attrs.append("]");
                    snapHeap.put(hid, "{\"id\":" + hid + ",\"type\":\"instance\",\"className\":\"" + esc(shortName)
                            + "\",\"attrs\":" + attrs + "}");
                }
            }
            return "{\"kind\":\"ref\",\"id\":" + hid + "}";
        }
        return "{\"kind\":\"str\",\"val\":\"" + esc(v.toString()) + "\"}";
    }

    private static void appendTreeMapEntries(Value nodeVal, StringBuilder out, boolean keysOnly, int[] count,
            Map<Integer, String> snapHeap, List<Integer> heapOrder, Set<Integer> seen, int depth) {
        if (!(nodeVal instanceof ObjectReference) || count[0] >= 100)
            return;
        ObjectReference node = (ObjectReference) nodeVal;
        appendTreeMapEntries(getFieldVal(node, "left"), out, keysOnly, count, snapHeap, heapOrder, seen, depth);
        if (count[0] >= 100)
            return;
        if (count[0] > 0)
            out.append(",");
        Value k = getFieldVal(node, "key");
        if (keysOnly) {
            out.append(serializeValue(k, snapHeap, heapOrder, seen, depth));
        } else {
            Value val = getFieldVal(node, "value");
            out.append("{\"key\":").append(serializeValue(k, snapHeap, heapOrder, seen, depth))
                    .append(",\"val\":").append(serializeValue(val, snapHeap, heapOrder, seen, depth)).append("}");
        }
        count[0]++;
        appendTreeMapEntries(getFieldVal(node, "right"), out, keysOnly, count, snapHeap, heapOrder, seen, depth);
    }

    private static void appendMapEntries(ObjectReference mapObj, StringBuilder out, boolean keysOnly,
            Map<Integer, String> snapHeap, List<Integer> heapOrder, Set<Integer> seen, int depth) {
        Value tableVal = getFieldVal(mapObj, "table");
        if (!(tableVal instanceof ArrayReference))
            return;
        ArrayReference table = (ArrayReference) tableVal;
        int count = 0;
        for (int i = 0; i < table.length() && count < 100; i++) {
            Value bucket = table.getValue(i);
            while (bucket instanceof ObjectReference && count < 100) {
                ObjectReference node = (ObjectReference) bucket;
                Value k = getFieldVal(node, "key");
                if (count > 0)
                    out.append(",");
                if (keysOnly) {
                    out.append(serializeValue(k, snapHeap, heapOrder, seen, depth));
                } else {
                    Value val = getFieldVal(node, "value");
                    out.append("{\"key\":").append(serializeValue(k, snapHeap, heapOrder, seen, depth))
                            .append(",\"val\":").append(serializeValue(val, snapHeap, heapOrder, seen, depth))
                            .append("}");
                }
                count++;
                bucket = getFieldVal(node, "next");
            }
        }
    }

    public static void main(String[] args) throws Exception {
        String classDir = args[0];
        String mainClass = args[1];
        int maxSteps = Math.min(Integer.parseInt(args[2]), 2000);
        String stdinPath = args[3];
        String outJsonPath = args[4];

        LaunchingConnector launcher = Bootstrap.virtualMachineManager().defaultConnector();
        Map<String, Connector.Argument> connArgs = launcher.defaultArguments();
        connArgs.get("main").setValue(mainClass);
        // Cap target user JVM memory for 512MB RAM hosts
        connArgs.get("options").setValue("-Xmx64m -XX:MaxMetaspaceSize=48m -XX:+UseSerialGC -cp \"" + classDir + "\"");

        VirtualMachine vm = launcher.launch(connArgs);
        Process proc = vm.process();

        try (OutputStream os = proc.getOutputStream();
                InputStream is = new FileInputStream(stdinPath)) {
            is.transferTo(os);
        } catch (Exception ignored) {
        }

        StringBuilder stdoutBuf = new StringBuilder();
        Thread outReader = new Thread(() -> {
            try (BufferedReader br = new BufferedReader(
                    new InputStreamReader(proc.getInputStream(), StandardCharsets.UTF_8))) {
                char[] buf = new char[1024];
                int n;
                while ((n = br.read(buf)) != -1) {
                    synchronized (stdoutBuf) {
                        stdoutBuf.append(buf, 0, n);
                    }
                }
            } catch (Exception ignored) {
            }
        });
        outReader.setDaemon(true);
        outReader.start();

        EventRequestManager erm = vm.eventRequestManager();
        ClassPrepareRequest cpr = erm.createClassPrepareRequest();
        cpr.addClassFilter(mainClass);
        cpr.enable();

        List<String> stepsJson = new ArrayList<>();
        Map<Integer, Integer> lineCounts = new LinkedHashMap<>();
        int lastLine = 0;
        long execStartMs = -1L; // Starts ONLY when main() starts executing
        boolean truncated = false;
        StepRequest stepReq = null;

        EventQueue queue = vm.eventQueue();
        boolean running = true;
        while (running) {
            EventSet eventSet = queue.remove(8000);
            if (eventSet == null)
                break;
            for (Event ev : eventSet) {
                if (ev instanceof VMDeathEvent || ev instanceof VMDisconnectEvent) {
                    running = false;
                    break;
                }
                if (ev instanceof ClassPrepareEvent) {
                    ClassPrepareEvent cpe = (ClassPrepareEvent) ev;
                    ReferenceType rt = cpe.referenceType();
                    for (Method m : rt.methodsByName("main")) {
                        Location loc = m.location();
                        if (loc != null) {
                            BreakpointRequest bpr = erm.createBreakpointRequest(loc);
                            bpr.enable();
                        }
                    }
                } else if (ev instanceof BreakpointEvent || ev instanceof StepEvent) {
                    LocatableEvent le = (LocatableEvent) ev;
                    ThreadReference tr = le.thread();
                    Location loc = le.location();
                    String clsName = loc.declaringType().name();
                    boolean isUserClass = !clsName.startsWith("java.") && !clsName.startsWith("javax.")
                            && !clsName.startsWith("sun.") && !clsName.startsWith("jdk.")
                            && !clsName.startsWith("com.sun.");

                    if (isUserClass && loc.lineNumber() > 0) {
                        if (execStartMs < 0) {
                            execStartMs = System.currentTimeMillis();
                        }
                        if (stepsJson.size() >= maxSteps || (System.currentTimeMillis() - execStartMs) > MAX_EXEC_MS) {
                            truncated = true;
                            vm.exit(0);
                            running = false;
                            break;
                        }
                        int curLine = loc.lineNumber();
                        Map<Integer, String> snapHeap = new LinkedHashMap<>();
                        List<Integer> heapOrder = new ArrayList<>();
                        Set<Integer> seen = new HashSet<>();

                        List<StackFrame> allFrames = tr.frames();
                        List<StackFrame> userFrames = new ArrayList<>();
                        for (StackFrame sf : allFrames) {
                            String cn = sf.location().declaringType().name();
                            if (!cn.startsWith("java.") && !cn.startsWith("javax.") && !cn.startsWith("sun.")
                                    && !cn.startsWith("jdk.")) {
                                userFrames.add(sf);
                            }
                        }
                        Collections.reverse(userFrames);

                        StringBuilder framesJson = new StringBuilder("[");
                        for (int fi = 0; fi < userFrames.size(); fi++) {
                            StackFrame sf = userFrames.get(fi);
                            if (fi > 0)
                                framesJson.append(",");
                            String mName = sf.location().method().name();
                            boolean isGlobal = (fi == 0 && "main".equals(mName));
                            boolean isActive = (fi == userFrames.size() - 1);
                            StringBuilder varsJson = new StringBuilder("[");
                            boolean firstVar = true;
                            try {
                                ObjectReference thisObj = sf.thisObject();
                                if (thisObj != null) {
                                    firstVar = false;
                                    varsJson.append("{\"name\":\"this\",\"val\":")
                                            .append(serializeValue(thisObj, snapHeap, heapOrder, seen, 0)).append("}");
                                }
                                for (LocalVariable lv : sf.visibleVariables()) {
                                    if ("args".equals(lv.name()) && isGlobal)
                                        continue;
                                    if (!firstVar)
                                        varsJson.append(",");
                                    firstVar = false;
                                    Value lvVal = sf.getValue(lv);
                                    varsJson.append("{\"name\":\"").append(esc(lv.name())).append("\",\"val\":")
                                            .append(serializeValue(lvVal, snapHeap, heapOrder, seen, 0)).append("}");
                                }
                            } catch (AbsentInformationException ignored) {
                            }
                            varsJson.append("]");
                            framesJson.append("{\"frameId\":\"").append(isGlobal ? "global" : "f" + fi)
                                    .append("\",\"funcName\":\"").append(esc(isGlobal ? "main (Global)" : mName))
                                    .append("\",\"parentFrameId\":null,\"isGlobal\":").append(isGlobal)
                                    .append(",\"isActive\":").append(isActive)
                                    .append(",\"isExitedParent\":false,\"line\":").append(sf.location().lineNumber())
                                    .append(",\"vars\":").append(varsJson).append(",\"returnVal\":null}");
                        }
                        framesJson.append("]");

                        StringBuilder heapJson = new StringBuilder("{");
                        boolean firstH = true;
                        for (Integer hid : heapOrder) {
                            if (!firstH)
                                heapJson.append(",");
                            firstH = false;
                            heapJson.append("\"").append(hid).append("\":").append(snapHeap.get(hid));
                        }
                        heapJson.append("}");

                        StringBuilder orderJson = new StringBuilder("[");
                        for (int hi = 0; hi < heapOrder.size(); hi++) {
                            if (hi > 0)
                                orderJson.append(",");
                            orderJson.append(heapOrder.get(hi));
                        }
                        orderJson.append("]");

                        String outNow;
                        synchronized (stdoutBuf) {
                            outNow = stdoutBuf.toString();
                        }

                        stepsJson.add(
                                "{\"step\":" + stepsJson.size() + ",\"line\":" + curLine + ",\"prevLine\":" + lastLine
                                        + ",\"event\":\"step_line\",\"frames\":" + framesJson + ",\"heap\":" + heapJson
                                        + ",\"heapOrder\":" + orderJson + ",\"stdout\":\"" + esc(outNow)
                                        + "\",\"exception\":null}");
                        lineCounts.put(curLine, lineCounts.getOrDefault(curLine, 0) + 1);
                        lastLine = curLine;
                    }

                    if (stepReq == null) {
                        stepReq = erm.createStepRequest(tr, StepRequest.STEP_LINE, StepRequest.STEP_INTO);
                        stepReq.addClassExclusionFilter("java.*");
                        stepReq.addClassExclusionFilter("javax.*");
                        stepReq.addClassExclusionFilter("sun.*");
                        stepReq.addClassExclusionFilter("jdk.*");
                        stepReq.addClassExclusionFilter("com.sun.*");
                        stepReq.enable();
                    }
                }
            }
            eventSet.resume();
        }

        outReader.join(500);
        String finalOut;
        synchronized (stdoutBuf) {
            finalOut = stdoutBuf.toString();
        }
        long elapsed = execStartMs > 0 ? (System.currentTimeMillis() - execStartMs) : 0;

        StringBuilder out = new StringBuilder();
        out.append("{\"steps\":[");
        for (int i = 0; i < stepsJson.size(); i++) {
            if (i > 0)
                out.append(",");
            out.append(stepsJson.get(i));
        }
        out.append("],\"lineExecCounts\":{");
        boolean firstLc = true;
        for (Map.Entry<Integer, Integer> e : lineCounts.entrySet()) {
            if (!firstLc)
                out.append(",");
            firstLc = false;
            out.append("\"").append(e.getKey()).append("\":").append(e.getValue());
        }
        out.append("},\"truncated\":").append(truncated)
                .append(",\"elapsedMs\":").append(elapsed)
                .append(",\"stdout\":\"").append(esc(finalOut)).append("\"}");

        try (Writer w = new OutputStreamWriter(new FileOutputStream(outJsonPath), StandardCharsets.UTF_8)) {
            w.write(out.toString());
        }
    }
}