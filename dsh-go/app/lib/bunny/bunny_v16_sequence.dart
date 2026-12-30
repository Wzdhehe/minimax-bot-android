// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:collection';
import 'dart:math' show max;

typedef TaskOrder = (int, int);

int _compare(TaskOrder a, TaskOrder b) => a.$1 == b.$1 ? a.$2.compareTo(b.$2) : a.$1.compareTo(b.$1);

/// Path-copy AVL. Subtree sizes give both lazy list indexing and inverse
/// positions, including when a late file inserts before thousands of rows.
class TaskSequence<T> extends ListBase<T> {
  TaskSequence() : _root = null;
  TaskSequence._(this._root);
  final _Node<T>? _root;

  @override
  int get length => _root?.size ?? 0;
  @override
  set length(int value) => throw UnsupportedError('snapshot');
  @override
  void operator []=(int i, T value) => throw UnsupportedError('snapshot');

  @override
  T operator [](int index) {
    RangeError.checkValidIndex(index, this);
    var node = _root!;
    while (true) {
      final left = node.left?.size ?? 0;
      if (index == left) return node.value;
      if (index < left) {
        node = node.left!;
      } else {
        index -= left + 1;
        node = node.right!;
      }
    }
  }

  int? position(TaskOrder key) {
    var node = _root;
    var offset = 0;
    while (node != null) {
      final cmp = _compare(key, node.key);
      if (cmp < 0) {
        node = node.left;
      } else {
        offset += node.left?.size ?? 0;
        if (cmp == 0) return offset;
        offset++;
        node = node.right;
      }
    }
    return null;
  }

  TaskSequence<T> put(TaskOrder key, T value) =>
      TaskSequence._(_root?.put(key, value) ?? _Node(key, value, null, null));
}

class _Node<T> {
  _Node(this.key, this.value, this.left, this.right)
    : size = 1 + (left?.size ?? 0) + (right?.size ?? 0),
      height = 1 + max(left?.height ?? 0, right?.height ?? 0);

  final TaskOrder key;
  final T value;
  final _Node<T>? left, right;
  final int size, height;
  int get balance => (left?.height ?? 0) - (right?.height ?? 0);

  _Node<T> rotateRight() {
    final pivot = left!;
    return _Node(pivot.key, pivot.value, pivot.left, _Node(key, value, pivot.right, right));
  }

  _Node<T> rotateLeft() {
    final pivot = right!;
    return _Node(pivot.key, pivot.value, _Node(key, value, left, pivot.left), pivot.right);
  }

  _Node<T> put(TaskOrder k, T v) {
    final cmp = _compare(k, key);
    if (cmp == 0) return _Node(key, v, left, right);
    final child = (cmp < 0 ? left : right)?.put(k, v) ?? _Node<T>(k, v, null, null);
    final next = _Node(key, value, cmp < 0 ? child : left, cmp > 0 ? child : right);
    if (next.balance > 1) {
      return (child.balance < 0 ? _Node(key, value, child.rotateLeft(), right) : next).rotateRight();
    }
    if (next.balance < -1) {
      return (child.balance > 0 ? _Node(key, value, left, child.rotateRight()) : next).rotateLeft();
    }
    return next;
  }
}
