import { search } from './search';

const command = (title: string, keywords?: string) => ({ title, keywords, group: '', run: () => {} });
const titles = (text: string, ...commands: ReturnType<typeof command>[]) => search(commands, text).map(c => c.title);

describe('search', () => {
    it('puts the closest title first', () => {
        const found = titles('order', command('reorder'), command('old_orders'), command('orders'), command('order'));
        expect(found).toEqual(['order', 'orders', 'old_orders', 'reorder']);
    });

    it('finds by a keyword and by letters in order', () => {
        expect(titles('quit', command('Disconnect', 'close quit'))).toEqual(['Disconnect']);
        expect(titles('nwq', command('New query'), command('Export'))).toEqual(['New query']);
    });

    it('leaves out the rest', () => {
        expect(titles('xyz', command('orders'))).toEqual([]);
    });
});
