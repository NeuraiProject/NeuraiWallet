import Foundation

extension MarketAPI {
    static func fetchMarketData(currency: String, completion: @escaping (Result<MarketData, Error>) -> Void) {
        Task {
            do {
                guard let quote = try await fetchPrice(currency: currency) else { throw CurrencyError() }
                let sats = numberFormatter.string(from: NSNumber(value: 100_000_000 / quote.rateDouble)) ?? "--"
                let market = MarketData(sats: sats, price: quote.formattedRate ?? quote.rate,
                                        rate: quote.rateDouble, dateString: quote.lastUpdate)
                completion(.success(market))
            } catch {
                completion(.failure(error))
            }
        }
    }
}
