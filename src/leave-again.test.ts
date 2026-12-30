import { describe, expect, it, vi } from 'vitest';
import {
  rememberLeaving,
  type PageNavigateEvent,
  type PageNavigation,
} from './leave-again';

const URL = 'https://app.notesploy.com/settings';

function setup() {
  let listener = (_event: PageNavigateEvent) => {};
  let time = 0;
  const navigation = {
    addEventListener: (_type, added) => {
      listener = added;
    },
    traverseTo: vi.fn(),
  } satisfies PageNavigation;
  const location = { assign: vi.fn(), replace: vi.fn(), reload: vi.fn() };
  const again = rememberLeaving(navigation, location, () => time);
  return {
    navigation,
    location,
    again,
    advance: (ms: number) => {
      time += ms;
    },
    navigate: (
      navigationType: PageNavigateEvent['navigationType'],
      more: Partial<PageNavigateEvent> = {},
      sameDocument = false,
    ) =>
      listener({
        navigationType,
        destination: { url: URL, key: 'entry-3', sameDocument },
        formData: null,
        downloadRequest: null,
        ...more,
      }),
  };
}

describe('rememberLeaving', () => {
  it('follows the same link again, once', () => {
    const { navigate, again, location } = setup();
    navigate('push');
    again();
    again();
    expect(location.assign.mock.calls).toEqual([[URL]]);
  });

  it('repeats each way to leave in kind', () => {
    const { navigate, again, location, navigation } = setup();
    navigate('replace');
    again();
    expect(location.replace).toHaveBeenCalledWith(URL);
    navigate('reload');
    again();
    expect(location.reload).toHaveBeenCalledTimes(1);
    navigate('traverse');
    again();
    expect(navigation.traverseTo).toHaveBeenCalledWith('entry-3');
    expect(location.assign).not.toHaveBeenCalled();
  });

  it('forgets it when the user has gone on inside the web app', () => {
    const { navigate, again, location } = setup();
    navigate('push');
    navigate('push', {}, true);
    again();
    expect(location.assign).not.toHaveBeenCalled();
  });

  it('never sends a form twice', () => {
    const { navigate, again, location } = setup();
    navigate('push');
    navigate('push', { formData: {} });
    again();
    expect(location.assign).not.toHaveBeenCalled();
  });

  it('is not misled by a download', () => {
    const { navigate, again, location } = setup();
    navigate('push');
    navigate('push', { downloadRequest: 'notes.zip' });
    again();
    expect(location.assign).toHaveBeenCalledTimes(1);
  });

  it('does not go anywhere long after', () => {
    const { navigate, again, advance, location } = setup();
    navigate('push');
    advance(11_000);
    again();
    expect(location.assign).not.toHaveBeenCalled();
  });
});
