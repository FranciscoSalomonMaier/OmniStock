import { withProviderDeadline } from '../core/provider-request-budget';
import { ConfigService } from '@nestjs/config';
import { MercadoLivreApiClient } from './mercado-livre-api.client';

describe('MercadoLivreApiClient provider errors', () => {
  const client = new MercadoLivreApiClient(
    new ConfigService({
      MERCADO_LIVRE_CLIENT_SECRET: 'private-secret',
    }),
  );
  afterEach(() => jest.restoreAllMocks());

  it('sends the verifier only in the token exchange body', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          access_token: 'test',
          expires_in: 3600,
          user_id: 1,
        }),
      ),
    );
    await client.exchangeAuthorizationCode('auth-code', 'private-verifier');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).not.toContain('private-verifier');
    if (typeof init?.body !== 'string') throw new Error('Expected form body');
    const body = new URLSearchParams(init.body);
    expect(body.get('code_verifier')).toBe('private-verifier');
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('code')).toBe('auth-code');
  });
  it('redacts the verifier even if the provider echoes it', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          error: 'invalid_grant',
          message: 'private-verifier private-secret auth-code',
        }),
        { status: 400 },
      ),
    );
    try {
      await client.exchangeAuthorizationCode('auth-code', 'private-verifier');
      throw new Error('Expected rejection');
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain('invalid_grant');
      expect(message).not.toContain('private-verifier');
      expect(message).not.toContain('private-secret');
      expect(message).not.toContain('auth-code');
    }
  });
  it('preserves HTTP status, provider code and validation causes without credentials', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          error: 'validation_error',
          message: 'Invalid quantity private-secret private-token',
          cause: [
            {
              code: 'item.available_quantity.invalid',
              message: 'Quantity must be positive',
            },
          ],
        }),
        { status: 400, headers: { 'x-request-id': 'request-123' } },
      ),
    );
    try {
      await client.updateItem('private-token', 'MLB123', {
        available_quantity: 0,
      });
      throw new Error('Expected rejection');
    } catch (error) {
      expect(error).toMatchObject({
        providerStatus: 400,
        providerRequestId: 'request-123',
        retryable: false,
      });
      const message = (error as Error).message;
      expect(message).toContain('HTTP 400');
      expect(message).toContain('validation_error');
      expect(message).toContain('item.available_quantity.invalid');
      expect(message).not.toContain('private-secret');
      expect(message).not.toContain('private-token');
    }
  });

  it('keeps authentication classification when provider returns HTML', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response('<html>blocked</html>', { status: 401 }));
    await expect(
      client.updateItem('token', 'MLB123', { available_quantity: 0 }),
    ).rejects.toMatchObject({
      code: 'REAUTH_REQUIRED',
      providerStatus: 401,
      retryable: false,
    });
  });
  it('explains a missing app permission (PolicyAgent 403)', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          code: 'PA_UNAUTHORIZED_RESULT_FROM_POLICIES',
          blocked_by: 'PolicyAgent',
          message: 'At least one policy returned UNAUTHORIZED.',
          status: 403,
        }),
        { status: 403 },
      ),
    );
    try {
      await client.getCurrentUser('private-token');
      throw new Error('Expected rejection');
    } catch (error) {
      expect(error).toMatchObject({
        code: 'PERMISSION_DENIED',
        providerStatus: 403,
        retryable: false,
      });
      const message = (error as Error).message;
      expect(message).toContain('Faturamento');
      expect(message).toContain('reconecte a conta');
      expect(message).toContain('At least one policy returned UNAUTHORIZED.');
      expect(message).not.toContain('private-token');
    }
  });
  it('delegates 429 retries to the durable webhook worker and preserves Retry-After', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'rate_limit' }), {
        status: 429,
        headers: { 'retry-after': '3' },
      }),
    );
    await expect(
      withProviderDeadline(Date.now() + 30000, () =>
        client.getCurrentUser('private-token'),
      ),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED', retryAfterSeconds: 3 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('does not call the provider after an expired processing budget', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');
    await expect(
      withProviderDeadline(Date.now() - 1, () =>
        client.getCurrentUser('private-token'),
      ),
    ).rejects.toMatchObject({ code: 'PROVIDER_TIMEOUT' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('downloads the authorized invoice XML with GET and a size limit', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response('<nfeProc/>'));
    const xml = await client.getInvoiceXml('tok', '123', 'INV/1', 1000);
    expect(xml.toString()).toBe('<nfeProc/>');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url as string).toMatch(
      /\/users\/123\/invoices\/documents\/xml\/INV%2F1\/authorized$/,
    );
    expect(init?.method).toBe('GET');
    fetchMock.mockResolvedValue(new Response('x'.repeat(1001)));
    await expect(
      client.getInvoiceXml('tok', '123', 'INV-1', 1000),
    ).rejects.toMatchObject({ code: 'INVALID_PROVIDER_RESPONSE' });
  });
});
