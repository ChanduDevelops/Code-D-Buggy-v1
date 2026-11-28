import { SupportedLanguage } from '../types/trace';

export interface PresetDefinition {
  label: string;
  watches: string[];
  stdin?: string;
  code: Record<SupportedLanguage, string>;
}

export const MULTI_LANG_PRESETS: Record<string, PresetDefinition> = {
  starter: {
    label: '0. Default Starter (Hello Code D Buggy)',
    watches: [],
    code: {
      python: `# change your code here
print("Hello Code D Buggy")`,
      java: `// change your code here
public class Main {
    public static void main(String[] args) {
        System.out.println("Hello Code D Buggy");
    }
}`,
      javascript: `// change your code here
console.log("Hello Code D Buggy");`,
      c: `// change your code here
#include <stdio.h>

int main() {
    printf("Hello Code D Buggy\\n");
    return 0;
}`,
      cpp: `// change your code here
#include <iostream>
using namespace std;

int main() {
    cout << "Hello Code D Buggy" << endl;
    return 0;
}`,
      csharp: `// change your code here
using System;

class Program {
    static void Main(string[] args) {
        Console.WriteLine("Hello Code D Buggy");
    }
}`,
      go: `// change your code here
package main

import "fmt"

func main() {
    fmt.Println("Hello Code D Buggy")
}`,
      rust: `// change your code here
fn main() {
    println!("Hello Code D Buggy");
}`,
    },
  },

  stdlib_modules: {
    label: '1. Full Stdlib Modules Demo (Any Module & Method)',
    watches: ['counts', 'result'],
    code: {
      python: `import math, json, heapq
from collections import Counter

nums = [14, 3, 27, 9, 42]
heapq.heapify(nums)
smallest = heapq.heappop(nums)
counts = Counter("code-d-buggy")
result = {"smallest": smallest, "sqrt144": math.isqrt(144), "d_count": counts["d"]}
print(json.dumps(result))`,
      java: `import java.util.*;
import java.util.stream.*;

public class Main {
    public static void main(String[] args) {
        List<Integer> nums = Arrays.asList(14, 3, 27, 9, 42);
        List<Integer> sorted = nums.stream().sorted().collect(Collectors.toList());
        Map<String, Integer> counts = new LinkedHashMap<>();
        counts.put("min", sorted.get(0));
        counts.put("max", sorted.get(sorted.size() - 1));
        System.out.println("Sorted: " + sorted + " | Summary: " + counts);
    }
}`,
      javascript: `const crypto = require('node:crypto');

const nums = [14, 3, 27, 9, 42].sort((a, b) => a - b);
const counts = new Map([['min', nums[0]], ['max', nums[nums.length - 1]]]);
const digest = crypto.createHash('sha256').update('code-d-buggy').digest('hex').slice(0, 10);
console.log('Sorted:', nums, 'SHA256:', digest, 'Map size:', counts.size);`,
      c: `#include <stdio.h>
#include <math.h>
#include <string.h>

int main() {
    const char* msg = "Code-D-Buggy";
    double root = sqrt(144.0);
    printf("Len=%zu, sqrt(144)=%.1f, msg=%s\\n", strlen(msg), root, msg);
    return 0;
}`,
      cpp: `#include <iostream>
#include <vector>
#include <algorithm>
#include <numeric>
using namespace std;

int main() {
    vector<int> nums = {14, 3, 27, 9, 42};
    sort(nums.begin(), nums.end());
    int total = accumulate(nums.begin(), nums.end(), 0);
    cout << "Min=" << nums.front() << " Max=" << nums.back() << " Sum=" << total << endl;
    return 0;
}`,
      csharp: `using System;
using System.Linq;
using System.Collections.Generic;

class Program {
    static void Main(string[] args) {
        var nums = new List<int> { 14, 3, 27, 9, 42 };
        var ordered = nums.OrderBy(x => x).ToList();
        Console.WriteLine($"Min={ordered.First()} Max={ordered.Last()} Sum={ordered.Sum()}");
    }
}`,
      go: `package main

import (
    "fmt"
    "math"
    "sort"
    "strings"
)

func main() {
    nums := []int{14, 3, 27, 9, 42}
    sort.Ints(nums)
    label := strings.ToUpper("code-d-buggy")
    fmt.Printf("%s | min=%d max=%d sqrt=%.1f\\n", label, nums[0], nums[len(nums)-1], math.Sqrt(144))
}`,
      rust: `use std::collections::HashMap;

fn main() {
    let mut nums = vec![14, 3, 27, 9, 42];
    nums.sort();
    let mut counts: HashMap<char, i32> = HashMap::new();
    for ch in "code-d-buggy".chars() {
        *counts.entry(ch).or_insert(0) += 1;
    }
    println!("Sorted: {:?} | 'd' count: {}", nums, counts.get(&'d').unwrap_or(&0));
}`,
    },
  },

  linked_list: {
    label: '2. Singly Linked List Reversal (Horizontal Pointers)',
    watches: ['curr', 'prev', 'head'],
    code: {
      python: `class Node:
    def __init__(self, val, next_node=None):
        self.val = val
        self.next = next_node

head = Node(10, Node(20, Node(30, Node(40))))

prev = None
curr = head
while curr is not None:
    nxt = curr.next
    curr.next = prev
    prev = curr
    curr = nxt

head = prev
print("Reversed head:", head.val, "->", head.next.val)`,
      java: `class Node {
    int val;
    Node next;

    Node(int val, Node next_node) {
        this.val = val;
        this.next = next_node;
    }
}

public class Main {
    public static void main(String[] args) {
        Node head = new Node(10, new Node(20, new Node(30, new Node(40, null))));
        Node prev = null;
        Node curr = head;
        while (curr != null) {
            Node nxt = curr.next;
            curr.next = prev;
            prev = curr;
            curr = nxt;
        }
        head = prev;
        System.out.println("Reversed head: " + head.val + " -> " + head.next.val);
    }
}`,
      javascript: `class Node {
    constructor(val, next_node = null) {
        this.val = val;
        this.next = next_node;
    }
}

let head = new Node(10, new Node(20, new Node(30, new Node(40))));
let prev = null;
let curr = head;

while (curr !== null) {
    let nxt = curr.next;
    curr.next = prev;
    prev = curr;
    curr = nxt;
}

head = prev;
console.log("Reversed head:", head.val, "->", head.next.val);`,
      c: `#include <stdio.h>
#include <stdlib.h>

struct Node {
    int val;
    struct Node* next;
};

struct Node* create_node(int val, struct Node* next_node) {
    struct Node* n = (struct Node*)malloc(sizeof(struct Node));
    n->val = val;
    n->next = next_node;
    return n;
}

int main() {
    struct Node* head = create_node(10, create_node(20, create_node(30, create_node(40, NULL))));
    struct Node* prev = NULL;
    struct Node* curr = head;
    while (curr != NULL) {
        struct Node* nxt = curr->next;
        curr->next = prev;
        prev = curr;
        curr = nxt;
    }
    head = prev;
    printf("Reversed head: %d -> %d\\n", head->val, head->next->val);
    return 0;
}`,
      cpp: `#include <iostream>
using namespace std;

class Node {
public:
    int val;
    Node* next;
    Node(int v, Node* nxt = nullptr) : val(v), next(nxt) {}
};

int main() {
    Node* head = new Node(10, new Node(20, new Node(30, new Node(40))));
    Node* prev = nullptr;
    Node* curr = head;
    while (curr != nullptr) {
        Node* nxt = curr->next;
        curr->next = prev;
        prev = curr;
        curr = nxt;
    }
    head = prev;
    cout << "Reversed head: " << head->val << " -> " << head->next->val << endl;
    return 0;
}`,
      csharp: `using System;

class Node {
    public int val;
    public Node next;
    public Node(int val, Node next_node = null) {
        this.val = val;
        this.next = next_node;
    }
}

class Program {
    static void Main(string[] args) {
        Node head = new Node(10, new Node(20, new Node(30, new Node(40))));
        Node prev = null;
        Node curr = head;
        while (curr != null) {
            Node nxt = curr.next;
            curr.next = prev;
            prev = curr;
            curr = nxt;
        }
        head = prev;
        Console.WriteLine($"Reversed head: {head.val} -> {head.next.val}");
    }
}`,
      go: `package main

import "fmt"

type Node struct {
    val  int
    next *Node
}

func main() {
    head := &Node{10, &Node{20, &Node{30, &Node{40, nil}}}}
    var prev *Node = nil
    curr := head
    for curr != nil {
        nxt := curr.next
        curr.next = prev
        prev = curr
        curr = nxt
    }
    head = prev
    fmt.Printf("Reversed head: %d -> %d\\n", head.val, head.next.val)
}`,
      rust: `#[derive(Debug)]
struct Node {
    val: i32,
    next: Option<Box<Node>>,
}

fn main() {
    let mut head = Some(Box::new(Node {
        val: 10,
        next: Some(Box::new(Node {
            val: 20,
            next: Some(Box::new(Node { val: 30, next: None })),
        })),
    }));

    let mut prev: Option<Box<Node>> = None;
    let mut curr = head.take();
    while let Some(mut node) = curr {
        let nxt = node.next.take();
        node.next = prev;
        prev = Some(node);
        curr = nxt;
    }
    head = prev;
    if let Some(ref h) = head {
        println!("Reversed head: {}", h.val);
    }
}`,
    },
  },

  bst: {
    label: '3. Binary Search Tree (2D Tree Heap Graph)',
    watches: ['bst', 'val'],
    code: {
      python: `class TreeNode:
    def __init__(self, key):
        self.key = key
        self.left = None
        self.right = None

def insert(root, key):
    if root is None:
        return TreeNode(key)
    if key < root.key:
        root.left = insert(root.left, key)
    else:
        root.right = insert(root.right, key)
    return root

bst = None
for val in [50, 30, 70, 20, 40, 60]:
    bst = insert(bst, val)

print("Root:", bst.key, "Left:", bst.left.key, "Right:", bst.right.key)`,
      java: `class TreeNode {
    int key;
    TreeNode left;
    TreeNode right;

    TreeNode(int key) {
        this.key = key;
    }
}

public class Main {
    static TreeNode insert(TreeNode root, int key) {
        if (root == null) return new TreeNode(key);
        if (key < root.key) root.left = insert(root.left, key);
        else root.right = insert(root.right, key);
        return root;
    }

    public static void main(String[] args) {
        TreeNode bst = null;
        int[] vals = {50, 30, 70, 20, 40, 60};
        for (int val : vals) bst = insert(bst, val);
        System.out.println("Root: " + bst.key + " Left: " + bst.left.key + " Right: " + bst.right.key);
    }
}`,
      javascript: `class TreeNode {
    constructor(key) {
        this.key = key;
        this.left = null;
        this.right = null;
    }
}

function insert(root, key) {
    if (root === null) return new TreeNode(key);
    if (key < root.key) root.left = insert(root.left, key);
    else root.right = insert(root.right, key);
    return root;
}

let bst = null;
for (const val of [50, 30, 70, 20, 40, 60]) {
    bst = insert(bst, val);
}
console.log("Root:", bst.key, "Left:", bst.left.key, "Right:", bst.right.key);`,
      c: `#include <stdio.h>
#include <stdlib.h>

struct TreeNode {
    int key;
    struct TreeNode* left;
    struct TreeNode* right;
};

struct TreeNode* insert(struct TreeNode* root, int key) {
    if (root == NULL) {
        struct TreeNode* n = (struct TreeNode*)malloc(sizeof(struct TreeNode));
        n->key = key;
        n->left = NULL;
        n->right = NULL;
        return n;
    }
    if (key < root->key) root->left = insert(root->left, key);
    else root->right = insert(root->right, key);
    return root;
}

int main() {
    struct TreeNode* bst = NULL;
    int vals[] = {50, 30, 70, 20, 40, 60};
    for (int i = 0; i < 6; i++) bst = insert(bst, vals[i]);
    printf("Root: %d Left: %d Right: %d\\n", bst->key, bst->left->key, bst->right->key);
    return 0;
}`,
      cpp: `#include <iostream>
using namespace std;

class TreeNode {
public:
    int key;
    TreeNode* left;
    TreeNode* right;
    TreeNode(int k) : key(k), left(nullptr), right(nullptr) {}
};

TreeNode* insert(TreeNode* root, int key) {
    if (root == nullptr) return new TreeNode(key);
    if (key < root->key) root->left = insert(root->left, key);
    else root->right = insert(root->right, key);
    return root;
}

int main() {
    TreeNode* bst = nullptr;
    int vals[] = {50, 30, 70, 20, 40, 60};
    for (int val : vals) bst = insert(bst, val);
    cout << "Root: " << bst->key << " Left: " << bst->left->key << " Right: " << bst->right->key << endl;
    return 0;
}`,
      csharp: `using System;

class TreeNode {
    public int key;
    public TreeNode left;
    public TreeNode right;
    public TreeNode(int key) { this.key = key; }
}

class Program {
    static TreeNode insert(TreeNode root, int key) {
        if (root == null) return new TreeNode(key);
        if (key < root.key) root.left = insert(root.left, key);
        else root.right = insert(root.right, key);
        return root;
    }

    static void Main(string[] args) {
        TreeNode bst = null;
        foreach (int val in new[] { 50, 30, 70, 20, 40, 60 }) bst = insert(bst, val);
        Console.WriteLine($"Root: {bst.key} Left: {bst.left.key} Right: {bst.right.key}");
    }
}`,
      go: `package main

import "fmt"

type TreeNode struct {
    key   int
    left  *TreeNode
    right *TreeNode
}

func insert(root *TreeNode, key int) *TreeNode {
    if root == nil {
        return &TreeNode{key: key}
    }
    if key < root.key {
        root.left = insert(root.left, key)
    } else {
        root.right = insert(root.right, key)
    }
    return root
}

func main() {
    var bst *TreeNode = nil
    for _, val := range []int{50, 30, 70, 20, 40, 60} {
        bst = insert(bst, val)
    }
    fmt.Printf("Root: %d Left: %d Right: %d\\n", bst.key, bst.left.key, bst.right.key)
}`,
      rust: `struct TreeNode {
    key: i32,
    left: Option<Box<TreeNode>>,
    right: Option<Box<TreeNode>>,
}

fn insert(root: Option<Box<TreeNode>>, key: i32) -> Option<Box<TreeNode>> {
    match root {
        None => Some(Box::new(TreeNode { key, left: None, right: None })),
        Some(mut node) => {
            if key < node.key {
                node.left = insert(node.left, key);
            } else {
                node.right = insert(node.right, key);
            }
            Some(node)
        }
    }
}

fn main() {
    let mut bst: Option<Box<TreeNode>> = None;
    for val in [50, 30, 70, 20, 40, 60] {
        bst = insert(bst, val);
    }
    if let Some(root) = bst {
        println!("Root: {} Left: {} Right: {}", root.key, root.left.unwrap().key, root.right.unwrap().key);
    }
}`,
    },
  },

  quicksort: {
    label: '4. Quicksort Partitioning (Call Stack & Arrays)',
    watches: ['data', 'pivot', 'low', 'high'],
    code: {
      python: `def partition(arr, low, high):
    pivot = arr[high]
    i = low - 1
    for j in range(low, high):
        if arr[j] <= pivot:
            i += 1
            arr[i], arr[j] = arr[j], arr[i]
    arr[i + 1], arr[high] = arr[high], arr[i + 1]
    return i + 1

def quicksort(arr, low, high):
    if low < high:
        pi = partition(arr, low, high)
        quicksort(arr, low, pi - 1)
        quicksort(arr, pi + 1, high)

data = [38, 12, 49, 7, 25, 19]
quicksort(data, 0, len(data) - 1)
print("Sorted array:", data)`,
      java: `import java.util.Arrays;

public class Main {
    static int partition(int[] arr, int low, int high) {
        int pivot = arr[high], i = low - 1;
        for (int j = low; j < high; j++) {
            if (arr[j] <= pivot) {
                i++;
                int tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
            }
        }
        int tmp = arr[i + 1]; arr[i + 1] = arr[high]; arr[high] = tmp;
        return i + 1;
    }

    static void quicksort(int[] arr, int low, int high) {
        if (low < high) {
            int pi = partition(arr, low, high);
            quicksort(arr, low, pi - 1);
            quicksort(arr, pi + 1, high);
        }
    }

    public static void main(String[] args) {
        int[] data = {38, 12, 49, 7, 25, 19};
        quicksort(data, 0, data.length - 1);
        System.out.println("Sorted array: " + Arrays.toString(data));
    }
}`,
      javascript: `function partition(arr, low, high) {
    const pivot = arr[high];
    let i = low - 1;
    for (let j = low; j < high; j++) {
        if (arr[j] <= pivot) {
            i++;
            [arr[i], arr[j]] = [arr[j], arr[i]];
        }
    }
    [arr[i + 1], arr[high]] = [arr[high], arr[i + 1]];
    return i + 1;
}

function quicksort(arr, low, high) {
    if (low < high) {
        const pi = partition(arr, low, high);
        quicksort(arr, low, pi - 1);
        quicksort(arr, pi + 1, high);
    }
}

const data = [38, 12, 49, 7, 25, 19];
quicksort(data, 0, data.length - 1);
console.log("Sorted array:", data);`,
      c: `#include <stdio.h>

int partition(int arr[], int low, int high) {
    int pivot = arr[high], i = low - 1;
    for (int j = low; j < high; j++) {
        if (arr[j] <= pivot) {
            i++;
            int tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
        }
    }
    int tmp = arr[i + 1]; arr[i + 1] = arr[high]; arr[high] = tmp;
    return i + 1;
}

void quicksort(int arr[], int low, int high) {
    if (low < high) {
        int pi = partition(arr, low, high);
        quicksort(arr, low, pi - 1);
        quicksort(arr, pi + 1, high);
    }
}

int main() {
    int data[] = {38, 12, 49, 7, 25, 19};
    quicksort(data, 0, 5);
    printf("Sorted: %d .. %d\\n", data[0], data[5]);
    return 0;
}`,
      cpp: `#include <iostream>
#include <utility>
using namespace std;

int partition(int arr[], int low, int high) {
    int pivot = arr[high], i = low - 1;
    for (int j = low; j < high; j++) {
        if (arr[j] <= pivot) {
            i++;
            swap(arr[i], arr[j]);
        }
    }
    swap(arr[i + 1], arr[high]);
    return i + 1;
}

void quicksort(int arr[], int low, int high) {
    if (low < high) {
        int pi = partition(arr, low, high);
        quicksort(arr, low, pi - 1);
        quicksort(arr, pi + 1, high);
    }
}

int main() {
    int data[] = {38, 12, 49, 7, 25, 19};
    quicksort(data, 0, 5);
    cout << "Sorted: " << data[0] << " .. " << data[5] << endl;
    return 0;
}`,
      csharp: `using System;

class Program {
    static int Partition(int[] arr, int low, int high) {
        int pivot = arr[high], i = low - 1;
        for (int j = low; j < high; j++) {
            if (arr[j] <= pivot) {
                i++;
                (arr[i], arr[j]) = (arr[j], arr[i]);
            }
        }
        (arr[i + 1], arr[high]) = (arr[high], arr[i + 1]);
        return i + 1;
    }

    static void Quicksort(int[] arr, int low, int high) {
        if (low < high) {
            int pi = Partition(arr, low, high);
            Quicksort(arr, low, pi - 1);
            Quicksort(arr, pi + 1, high);
        }
    }

    static void Main(string[] args) {
        int[] data = { 38, 12, 49, 7, 25, 19 };
        Quicksort(data, 0, data.Length - 1);
        Console.WriteLine("Sorted: " + string.Join(", ", data));
    }
}`,
      go: `package main

import "fmt"

func partition(arr []int, low, high int) int {
    pivot := arr[high]
    i := low - 1
    for j := low; j < high; j++ {
        if arr[j] <= pivot {
            i++
            arr[i], arr[j] = arr[j], arr[i]
        }
    }
    arr[i+1], arr[high] = arr[high], arr[i+1]
    return i + 1
}

func quicksort(arr []int, low, high int) {
    if low < high {
        pi := partition(arr, low, high)
        quicksort(arr, low, pi-1)
        quicksort(arr, pi+1, high)
    }
}

func main() {
    data := []int{38, 12, 49, 7, 25, 19}
    quicksort(data, 0, len(data)-1)
    fmt.Println("Sorted array:", data)
}`,
      rust: `fn partition(arr: &mut [i32], low: isize, high: isize) -> isize {
    let pivot = arr[high as usize];
    let mut i = low - 1;
    for j in low..high {
        if arr[j as usize] <= pivot {
            i += 1;
            arr.swap(i as usize, j as usize);
        }
    }
    arr.swap((i + 1) as usize, high as usize);
    i + 1
}

fn quicksort(arr: &mut [i32], low: isize, high: isize) {
    if low < high {
        let pi = partition(arr, low, high);
        quicksort(arr, low, pi - 1);
        quicksort(arr, pi + 1, high);
    }
}

fn main() {
    let mut data = [38, 12, 49, 7, 25, 19];
    let n = data.len() as isize;
    quicksort(&mut data, 0, n - 1);
    println!("Sorted array: {:?}", data);
}`,
    },
  },

  dp_knapsack: {
    label: '5. Dynamic Programming (Coin Change Table)',
    watches: ['amt', 'dp', 'choice'],
    code: {
      python: `coins = [1, 3, 4]
target = 6
dp = [0] + [999] * target
choice = [-1] * (target + 1)

for amt in range(1, target + 1):
    for c in coins:
        if amt >= c and dp[amt - c] + 1 < dp[amt]:
            dp[amt] = dp[amt - c] + 1
            choice[amt] = c

print(f"Min coins for {target}: {dp[target]}")`,
      java: `public class Main {
    public static void main(String[] args) {
        int[] coins = {1, 3, 4};
        int target = 6;
        int[] dp = {0, 999, 999, 999, 999, 999, 999};
        for (int amt = 1; amt <= target; amt++) {
            for (int c : coins) {
                if (amt >= c && dp[amt - c] + 1 < dp[amt]) {
                    dp[amt] = dp[amt - c] + 1;
                }
            }
        }
        System.out.println("Min coins for " + target + ": " + dp[target]);
    }
}`,
      javascript: `const coins = [1, 3, 4];
const target = 6;
const dp = [0, 999, 999, 999, 999, 999, 999];
for (let amt = 1; amt <= target; amt++) {
    for (const c of coins) {
        if (amt >= c && dp[amt - c] + 1 < dp[amt]) {
            dp[amt] = dp[amt - c] + 1;
        }
    }
}
console.log("Min coins for", target, ":", dp[target]);`,
      c: `#include <stdio.h>

int main() {
    int coins[] = {1, 3, 4};
    int target = 6;
    int dp[] = {0, 999, 999, 999, 999, 999, 999};
    for (int amt = 1; amt <= target; amt++) {
        for (int i = 0; i < 3; i++) {
            int c = coins[i];
            if (amt >= c && dp[amt - c] + 1 < dp[amt]) {
                dp[amt] = dp[amt - c] + 1;
            }
        }
    }
    printf("Min coins for %d: %d\\n", target, dp[target]);
    return 0;
}`,
      cpp: `#include <iostream>
using namespace std;

int main() {
    int coins[] = {1, 3, 4};
    int target = 6;
    int dp[] = {0, 999, 999, 999, 999, 999, 999};
    for (int amt = 1; amt <= target; amt++) {
        for (int c : coins) {
            if (amt >= c && dp[amt - c] + 1 < dp[amt]) {
                dp[amt] = dp[amt - c] + 1;
            }
        }
    }
    cout << "Min coins for " << target << ": " << dp[target] << endl;
    return 0;
}`,
      csharp: `using System;

class Program {
    static void Main(string[] args) {
        int[] coins = { 1, 3, 4 };
        int target = 6;
        int[] dp = { 0, 999, 999, 999, 999, 999, 999 };
        for (int amt = 1; amt <= target; amt++) {
            foreach (int c in coins) {
                if (amt >= c && dp[amt - c] + 1 < dp[amt]) {
                    dp[amt] = dp[amt - c] + 1;
                }
            }
        }
        Console.WriteLine($"Min coins for {target}: {dp[target]}");
    }
}`,
      go: `package main

import "fmt"

func main() {
    coins := []int{1, 3, 4}
    target := 6
    dp := []int{0, 999, 999, 999, 999, 999, 999}
    for amt := 1; amt <= target; amt++ {
        for _, c := range coins {
            if amt >= c && dp[amt-c]+1 < dp[amt] {
                dp[amt] = dp[amt-c] + 1
            }
        }
    }
    fmt.Printf("Min coins for %d: %d\\n", target, dp[target])
}`,
      rust: `fn main() {
    let coins = [1usize, 3, 4];
    let target = 6usize;
    let mut dp = [999; 7];
    dp[0] = 0;
    for amt in 1..=target {
        for &c in &coins {
            if amt >= c && dp[amt - c] + 1 < dp[amt] {
                dp[amt] = dp[amt - c] + 1;
            }
        }
    }
    println!("Min coins for {}: {}", target, dp[target]);
}`,
    },
  },
};
