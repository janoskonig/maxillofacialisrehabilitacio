import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { canNavigateAway, useUnsavedNavigation } from '@/hooks/useUnsavedNavigation';
const m=vi.hoisted(()=>({confirm:vi.fn(),showToast:vi.fn(),navigate:vi.fn()}));
vi.mock('@/contexts/ToastContext',()=>({useToast:()=>m}));
function Editor({dirty=true,saving=false}:{dirty?:boolean;saving?:boolean}){
  useUnsavedNavigation({dirty,saving,navigate:m.navigate});
  return <textarea aria-label="Piszkozat" defaultValue="Saját terv"/>;
}
afterEach(()=>{cleanup();vi.clearAllMocks();});

it('blocks internal links outside the editor until the user accepts discard', async()=>{
  m.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  render(<><a href="/today">Mai nap</a><Editor/></>);
  fireEvent.click(screen.getByText('Mai nap'));
  await waitFor(()=>expect(m.confirm).toHaveBeenCalledOnce());
  expect(m.navigate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Mai nap'));
  await waitFor(()=>expect(m.navigate).toHaveBeenCalledWith('/today'));
});

it('protects programmatic navigation during a save and releases the guard on unmount', async()=>{
  const {unmount}=render(<Editor saving/>);
  expect(await canNavigateAway()).toBe(false);
  expect(m.confirm).not.toHaveBeenCalled();
  expect(m.showToast).toHaveBeenCalledOnce();
  unmount();
  expect(await canNavigateAway()).toBe(true);
});

it('asks once for several drafts and allows a clean form to leave',async()=>{
  m.confirm.mockResolvedValue(true);
  const {rerender}=render(<><Editor/><Editor/></>);
  expect(await canNavigateAway()).toBe(true);
  expect(m.confirm).toHaveBeenCalledOnce();
  rerender(<Editor dirty={false}/>);
  expect(await canNavigateAway()).toBe(true);
  expect(m.confirm).toHaveBeenCalledOnce();
});

it('restores a Back gesture before asking, then replays a confirmed Back without losing Forward history',async()=>{
  const h=window.history;
  h.replaceState({__NA:true,other:'chart'},'', '/chart');
  h.pushState({__NA:true,other:'plan'},'', '/plan');
  const length=h.length;
  const route=vi.fn();
  window.addEventListener('popstate',route);
  try{
    m.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const {unmount}=render(<Editor/>);
    const draft=screen.getByLabelText('Piszkozat');
    fireEvent.change(draft,{target:{value:'Helyben maradó adatok'}});
    h.back();
    await waitFor(()=>expect(m.confirm).toHaveBeenCalledOnce());
    expect(location.pathname).toBe('/plan');
    expect(route).not.toHaveBeenCalled();
    expect(h.state.other).toBe('plan');
    expect(h.length).toBe(length);
    expect((draft as HTMLTextAreaElement).value).toBe('Helyben maradó adatok');
    h.back();
    await waitFor(()=>expect(route).toHaveBeenCalledOnce());
    expect(m.confirm).toHaveBeenCalledTimes(2);
    expect(location.pathname).toBe('/chart');
    expect(h.state.other).toBe('chart');
    unmount();
    h.forward();
    await waitFor(()=>expect(location.pathname).toBe('/plan'));
    expect(h.length).toBe(length);
  }finally{window.removeEventListener('popstate',route);}
});

it('blocks multi-entry Forward while saving without adding a history entry',async()=>{
  const h=window.history;
  h.replaceState({__NA:true},'', '/start');
  h.pushState({__NA:true},'', '/one');
  h.pushState({__NA:true},'', '/two');
  h.go(-2);
  await waitFor(()=>expect(location.pathname).toBe('/start'));
  const length=h.length;
  render(<Editor saving/>);
  h.go(2);
  await waitFor(()=>expect(m.showToast).toHaveBeenCalledOnce());
  expect(location.pathname).toBe('/start');
  expect(h.length).toBe(length);
  expect(m.confirm).not.toHaveBeenCalled();
});

it('replays Back after the last dirty form saves and unregisters its guard', async () => {
  const h = window.history;
  h.replaceState({__NA: true}, '', '/patients');
  h.pushState({__NA: true}, '', '/patients/example/view');
  let done!: (allowed: boolean) => void;
  const flush = vi.fn(() => new Promise<boolean>(resolve => { done = resolve; }));
  function Draft({ dirty }: {dirty: boolean}) {
    useUnsavedNavigation({ dirty, beforeLeave: flush });
    return null;
  }
  const { rerender } = render(<Draft dirty />);
  h.back();
  await waitFor(() => expect(flush).toHaveBeenCalledOnce());
  expect(location.pathname).toBe('/patients/example/view');
  rerender(<Draft dirty={false} />);
  done(true);
  await waitFor(() => expect(location.pathname).toBe('/patients'));
  expect(m.confirm).not.toHaveBeenCalled();
});
