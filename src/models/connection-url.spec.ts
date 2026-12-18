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
        });
    });

    it('fills in what is missing', () => {
        const url = parseConnectionUrl('mysql://localhost');
        expect(url).toEqual(jasmine.objectContaining({ dbType: 'MySQL', port: 3306, username: '', databaseName: '' }));
    });

    it('ignores other text', () => {
        expect(parseConnectionUrl('localhost')).toBeUndefined();
        expect(parseConnectionUrl('https://example.com')).toBeUndefined();
    });
});
