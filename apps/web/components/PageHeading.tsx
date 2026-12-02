import Link from 'next/link';
import type {ReactNode} from 'react';

export default function PageHeading({title, back, description, children}: {
  title: string; back?: string; description?: ReactNode; children?: ReactNode;
}) {
  return <header className="page-heading">
    {back && <Link className="market-back" href={back}>← Carteira</Link>}
    <div className="market-heading">
      <div><h1>{title}</h1>{description}</div>
      {children}
    </div>
  </header>;
}
