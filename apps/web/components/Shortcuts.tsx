'use client';
import {useEffect} from 'react';
import {useRouter} from 'next/navigation';
export default function Shortcuts() {
  const router = useRouter();
  useEffect(() => {
    function search(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return;
      event.preventDefault();
      const input = document.getElementById('market-query');
      if (input) input.focus();
      else router.push('/search');
    }
    window.addEventListener('keydown', search);
    return () => window.removeEventListener('keydown', search);
  }, [router]);
  return null;
}
