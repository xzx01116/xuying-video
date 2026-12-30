import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {decodeNovel} from './decodeNovel.ts'
import {evidenceRange, findPassage, inspectText, normalizeLines} from './textTools.ts'

test('中文 TXT 导入与换行处理', () => {
  assert.equal(decodeNovel(new Uint8Array([0xff, 0xfe, 0x2d, 0x4e])), '中')
  assert.equal(decodeNovel(new Uint8Array([0xfe, 0xff, 0x4e, 0x2d])), '中')
  assert.equal(decodeNovel(new Uint8Array([0xd6, 0xd0])), '中')
  assert.equal(normalizeLines('甲\r\n乙\r丙\n'), '甲\n乙\n丙\n')
})

test('忽略空白和空行，按 Unicode 字符计数，章节按编辑器偏移定位', () => {
  const text = '😀\n\n 第一章 晴 \n\n前言戏之耳。\n第二章 雨'
  const {outline, characters, paragraphs} = inspectText(text)
  assert.deepEqual(outline.map(item => item.title), ['正文开头', '第一章 晴', '第二章 雨'])
  assert.equal(text.slice(outline[2].offset), '第二章 雨')
  assert.equal(characters, Array.from(text.replace(/\s/g, '')).length)
  assert.equal(paragraphs, 4)
})

test('中文序号及无标题长文的段落导航', () => {
  assert.deepEqual(inspectText('一\n上篇\n二\n下篇').outline.map(item => item.title), ['一', '二'])
  const plain = inspectText('无标题\n\n'.repeat(51))
  assert.equal(plain.byChapter, false)
  assert.equal(plain.outline[1].title, '第 51 段')
  assert.equal(plain.outline[1].offset, 250)
})

test('双向查找与循环寻找', () => {
  const text = '风吹过，风停了'
  assert.deepEqual(findPassage(text, '风', 1, false), {start: 4, end: 5})
  assert.deepEqual(findPassage(text, '风', 0, true), {start: 4, end: 5})
  assert.deepEqual(findPassage(text, '风', 5, false), {start: 0, end: 1})
  assert.equal(findPassage(text, '雪', 0, false), null)
})

test('引用按 Python 位置匹配重复句，兼容扩展汉字、表情及 CRLF', () => {
  const source = '夜雨\r\n𠮷😀\r\n夜雨'
  const range = evidenceRange(source, 8, 10, '夜雨')
  assert.deepEqual(range, {start: 8, end: 10})
  assert.equal(normalizeLines(source).slice(range.start, range.end), '夜雨')
  assert.deepEqual(evidenceRange(source, 4, 8, '𠮷😀\r\n'), {start: 3, end: 8})
  assert.equal(evidenceRange(source, 6, 8, '夜雨'), null)
  assert.equal(evidenceRange(source, 8, 9, '夜雨'), null)
})

test('西游记样本识别全部一百回', () => {
  const body = normalizeLines(decodeNovel(readFileSync(new URL('../samples/西游记-简体中文.txt', import.meta.url))))
  const stats = inspectText(body)
  assert.equal(stats.outline.length, 100)
  assert.ok(body.slice(stats.outline[99].offset).startsWith('第一〇〇回'))
})
