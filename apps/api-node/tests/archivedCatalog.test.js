import { jest } from '@jest/globals';
import request from 'supertest';

// #287: les rutes del catàleg (llistats, cerca, mapa) demanen a MongoDB només esdeveniments no arxivats,
// i el detall per id continua retornant els arxivats. El model Event se simula: es comprova la consulta.
const EventModel = {
  find: jest.fn(),
  countDocuments: jest.fn(),
  aggregate: jest.fn(),
  findById: jest.fn(),
};
jest.unstable_mockModule('../src/models/Event.js', () => ({ default: EventModel }));
const { default: app } = await import('../src/app.js');

const ACTIVE = { _id: '6710f1c2a1b2c3d4e5f60801', title: 'Concert actiu', endDate: new Date('2099-01-01') };
const NOT_ARCHIVED = { archivedAt: null };

// Event.find(filtre).sort().skip().limit().lean()
function listQuery(items) {
  const query = { sort: () => query, skip: () => query, limit: () => query, lean: async () => items };
  return query;
}

beforeEach(() => {
  EventModel.find.mockReset().mockImplementation(() => listQuery([ACTIVE]));
  EventModel.countDocuments.mockReset().mockResolvedValue(1);
  EventModel.aggregate.mockReset().mockResolvedValue([{ items: [ACTIVE], total: [{ n: 1 }] }]);
  EventModel.findById.mockReset();
});

const firstFindFilter = () => EventModel.find.mock.calls[0][0];
const geoNearQuery = () => EventModel.aggregate.mock.calls[0][0][0].$geoNear.query;

describe('#287 el catàleg exclou els esdeveniments arxivats', () => {
  it.each([
    ['el llistat per defecte', '/events'],
    ['el llistat amb un "from" passat', '/events?from=2020-01-01T00:00:00Z'],
    ['el llistat amb filtres', '/events?category=Música&price=free&comarca=Barcelonès'],
    ['la cerca', '/events/search?q=concert'],
    ['la cerca amb un "from" passat', '/events/search?q=concert&from=2020-01-01T00:00:00Z'],
  ])('%s', async (_name, url) => {
    const res = await request(app).get(url);
    expect(res.status).toBe(200);
    expect(firstFindFilter()).toMatchObject(NOT_ARCHIVED);
    expect(EventModel.countDocuments.mock.calls[0][0]).toMatchObject(NOT_ARCHIVED);
  });

  it.each([
    ['el mapa (/events/nearby)', '/events/nearby?lat=41.387&lng=2.1701&radiusKm=2'],
    ['el llistat per proximitat', '/events?lat=41.387&lng=2.1701'],
    ['el mapa amb un "from" passat', '/events/nearby?lat=41.387&lng=2.1701&from=2020-01-01T00:00:00Z'],
  ])('%s, també dins de $geoNear', async (_name, url) => {
    const res = await request(app).get(url);
    expect(res.status).toBe(200);
    expect(geoNearQuery()).toMatchObject(NOT_ARCHIVED);
    expect(EventModel.find).not.toHaveBeenCalled();
  });

  it('les ubicacions del filtre del mapa (/events/locations)', async () => {
    EventModel.aggregate.mockResolvedValue([{ comarca: 'Barcelonès', municipality: 'Barcelona' }]);
    const res = await request(app).get('/events/locations');
    expect(res.status).toBe(200);
    const [firstStage] = EventModel.aggregate.mock.calls[0][0];
    expect(firstStage.$match).toMatchObject(NOT_ARCHIVED);
  });
});

describe('#287 els arxivats continuen accessibles pel seu id', () => {
  it('el detall retorna l’esdeveniment arxivat amb archivedAt', async () => {
    const archivedAt = new Date('2026-12-01T04:30:00Z');
    EventModel.findById.mockReturnValue({ lean: async () => ({ ...ACTIVE, endDate: new Date('2026-11-30'), archivedAt }) });
    const res = await request(app).get(`/events/${ACTIVE._id}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: ACTIVE._id, archivedAt: archivedAt.toISOString() });
  });

  it('el detall d’un esdeveniment actiu no porta archivedAt', async () => {
    EventModel.findById.mockReturnValue({ lean: async () => ACTIVE });
    const res = await request(app).get(`/events/${ACTIVE._id}`);
    expect(res.body).not.toHaveProperty('archivedAt');
  });
});
