import type {ReactNode} from 'react';

export default function ViewState({kind, title, children}: {
  kind: 'loading' | 'empty' | 'error' | 'stale'; title: string; children?: ReactNode;
}) {
  return <div className={'view-state view-state-' + kind + (kind === 'error' ? ' error' : '')} role={kind === 'error' ? 'alert' : kind === 'empty' ? undefined : 'status'}>
    <strong>{title}</strong>{children}
  </div>;
}
