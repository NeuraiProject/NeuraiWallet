//
//  MarketAPI.swift
//
//  Created by Marcos Rodriguez on 11/2/19.
//

import Foundation

class MarketAPI {
    private static func fetchData(_ url: URL, retries: Int = 3) async throws -> Data {
        do {
            let (data, response) = try await URLSession.shared.data(from: url)
            guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
                throw CurrencyError(errorDescription: "Price service unavailable.")
            }
            return data
        } catch {
            guard retries > 0, !Task.isCancelled else { throw error }
            return try await fetchData(url, retries: retries - 1)
        }
    }

    static func fetchPrice(currency: String) async throws -> WidgetDataStore? {
        guard let unit = fiatUnit(currency: currency) else {
            throw CurrencyError(errorDescription: "Invalid currency.")
        }
        let useBNR = unit.source == "BNR"
        let ticker = useBNR ? "usd" : unit.endPointKey.lowercased()
        guard let url = URL(string: "https://api.coingecko.com/api/v3/simple/price?ids=neurai&vs_currencies=\(ticker)") else {
            throw CurrencyError(errorDescription: "Invalid URL.")
        }
        let data = try await fetchData(url)
        let prices = try JSONDecoder().decode([String: [String: Double]].self, from: data)
        guard var rate = prices["neurai"]?[ticker], rate.isFinite, rate > 0 else {
            throw CurrencyError(errorDescription: "Invalid XNA price.")
        }
        if useBNR {
            let xml = try await fetchData(URL(string: "https://www.bnr.ro/nbrfxrates.xml")!)
            let parser = XMLParser(data: xml)
            let delegate = BNRXMLParserDelegate()
            parser.delegate = delegate
            guard parser.parse(), let usdToRon = delegate.usdRate, usdToRon.isFinite, usdToRon > 0 else {
                throw CurrencyError(errorDescription: "Invalid USD/RON rate.")
            }
            rate *= usdToRon
        }
        return WidgetDataStore(rate: String(rate), lastUpdate: ISO8601DateFormatter().string(from: Date()), rateDouble: rate)
    }

    static func fetchPrice(currency: String, completion: @escaping ((WidgetDataStore?, Error?) -> Void)) {
        Task {
            do {
                if let dataStore = try await fetchPrice(currency: currency) {
                    completion(dataStore, nil)
                } else {
                    completion(nil, CurrencyError(errorDescription: "No data received."))
                }
            } catch {
                completion(nil, error)
            }
        }
    }
}
