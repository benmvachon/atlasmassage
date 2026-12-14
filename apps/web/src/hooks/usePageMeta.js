import { useEffect } from 'react';

export const SITE_NAME = 'Atlas Bodywork';
export const DEFAULT_TITLE = 'Atlas Bodywork – Therapeutic Massage in Newton, MA';
export const DEFAULT_DESCRIPTION =
  'Therapeutic, evidence-informed massage in Newton, MA. Deep tissue, myofascial work, trigger point therapy and assisted stretching from licensed massage therapists.';

function setDescription(content) {
  let tag = document.querySelector('meta[name="description"]');
  if (!tag) {
    tag = document.createElement('meta');
    tag.setAttribute('name', 'description');
    document.head.appendChild(tag);
  }
  tag.setAttribute('content', content);
}

/**
 * Sets the tab title and meta description for a page, restoring the site
 * defaults on unmount. Pass a page name ("Services"); it becomes
 * "Services | Atlas Bodywork – Newton, MA". Pass no title for the defaults.
 */
export function usePageMeta(title, description) {
  useEffect(() => {
    document.title = title ? `${title} | ${SITE_NAME} – Newton, MA` : DEFAULT_TITLE;
    setDescription(description ?? DEFAULT_DESCRIPTION);
    return () => {
      document.title = DEFAULT_TITLE;
      setDescription(DEFAULT_DESCRIPTION);
    };
  }, [title, description]);
}
