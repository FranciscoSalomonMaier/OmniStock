import { mercadoLivreShipmentRelease } from './mercado-livre-shipment-release';

describe('mercadoLivreShipmentRelease', () => {
  const of = (status: string, substatus?: string, type = 'xd_drop_off') =>
    mercadoLivreShipmentRelease({
      id: 1,
      status,
      substatus,
      logistic: { type },
    }).state;

  it.each([
    ['ready_to_ship', 'invoice_pending', 'RELEASED'],
    ['handling', 'invoice_pending', 'RELEASED'],
    ['pending', 'buffered', 'WAITING'],
    ['ready_to_ship', 'buffered', 'WAITING'],
    ['pending', 'ready_to_fix', 'WAITING'],
    ['ready_to_ship', 'ready_to_print', 'PASSED'],
    ['shipped', undefined, 'PASSED'],
    ['cancelled', undefined, 'CANCELED'],
    ['ready_to_ship', undefined, 'UNKNOWN'],
    ['something_new', 'x', 'UNKNOWN'],
  ])('%s/%s is %s', (status, substatus, expected) =>
    expect(of(status, substatus)).toBe(expected),
  );

  it('does not guess for logistics without a documented invoice step', () =>
    expect(of('ready_to_ship', 'ready_to_print', 'self_service')).toBe(
      'UNKNOWN',
    ));

  it('keeps the release date', () =>
    expect(
      mercadoLivreShipmentRelease({
        id: 1,
        status: 'pending',
        substatus: 'buffered',
        lead_time: { buffering: { date: '2027-01-04T00:00:00.000-03:00' } },
      }),
    ).toEqual({
      state: 'WAITING',
      releaseDate: '2027-01-04T00:00:00.000-03:00',
    }));
});
