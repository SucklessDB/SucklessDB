import { parseConnectionUrl } from './connection-url';

describe('parseConnectionUrl', () => {
    it('reads every part and decodes it', () => {
        expect(parseConnectionUrl(' postgresql://me:p%40ss@db.example.com:6543/shop?sslmode=require ')).toEqual({
            dbType: 'PostgreSQL',
            host: 'db.example.com',
            port: 6543,
            username: 'me',
            password: 'p@ss',
            databaseName: 'shop',
            tls: { mode: 'require' },
        });
    });

    it('fills in what is missing', () => {
        const url = parseConnectionUrl('mysql://localhost');
        expect(url).toEqual(jasmine.objectContaining({ dbType: 'MySQL', port: 3306, username: '', databaseName: '' }));
    });

    it('reads passwords that were not encoded', () => {
        for (const password of ['p@ss', 'a/b#c?', '100%']) {
            const url = parseConnectionUrl(`postgres://me:${password}@db.example.com/shop`);
            expect(url).toEqual(jasmine.objectContaining({ password, host: 'db.example.com', databaseName: 'shop' }));
        }
    });

    it('reads IPv6 addresses', () => {
        const url = parseConnectionUrl('postgres://me@[::1]:6543/shop');
        expect(url).toEqual(jasmine.objectContaining({ host: '::1', port: 6543 }));
    });

    it('knows how both servers call encryption', () => {
        expect(parseConnectionUrl('mysql://h/d?ssl-mode=VERIFY_CA')?.tls).toEqual({ mode: 'verify' });
        expect(parseConnectionUrl('postgres://h/d?sslmode=disable')?.tls).toEqual({ mode: 'disable' });
        expect(parseConnectionUrl('postgres://h/d')?.tls).toBeUndefined();
    });

    it('ignores other text', () => {
        expect(parseConnectionUrl('localhost')).toBeUndefined();
        expect(parseConnectionUrl('https://example.com')).toBeUndefined();
    });
});
