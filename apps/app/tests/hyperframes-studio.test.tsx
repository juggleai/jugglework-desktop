import React from 'react';
import { test, expect, mock } from 'bun:test';
import TestRenderer, { act } from 'react-test-renderer';
import { HyperFramesStudio } from '../src/react-app/domains/session/panel/hyperframes-studio';

test('scrub survives revision update; only the export button requests native confirmation', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis,'window');
  const send = mock(async (_input: unknown) => ({cancelled:true}));
  Object.defineProperty(globalThis,'window',{configurable:true,value:{__JUGGLEWORK_ELECTRON__:{hyperframesStudio:send}}});
  const value = {workspaceId:'ws',sessionId:'ses',projectId:'project',turnId:'one',revision:1,width:320,height:180,fps:2,duration:1,frames:['a','b']};
  let view!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => { view = TestRenderer.create(<HyperFramesStudio value={value} />); });
    await act(async () => view.root.findByType('input').props.onChange({currentTarget:{valueAsNumber:0.6}}));
    await act(async () => view.update(<HyperFramesStudio value={{...value,turnId:'two',revision:2,frames:['c','d']}} />));
    expect(view.root.findByType('img').props.src).toBe('data:image/jpeg;base64,d');
    expect(send).not.toHaveBeenCalled();
    await act(async () => view.root.findByType('header').findByType('button').props.onClick());
    expect(send.mock.calls).toEqual([[{workspaceId:'ws',sessionId:'ses',projectId:'project',turnId:'two',revision:2,action:'export'}]]);
    expect(view.root.findByType('header').findByType('button').props.disabled).toBe(false);
  } finally {
    await act(async () => view?.unmount());
    if (original) Object.defineProperty(globalThis,'window',original);
    else Reflect.deleteProperty(globalThis,'window');
  }
});
