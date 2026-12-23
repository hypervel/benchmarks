package main

import (
	laravel "go.laravel.com"
	"go.laravel.com/config"
	"go.laravel.com/db"
	"go.laravel.com/db/mysql"
	"go.laravel.com/routing"
)

func main() {
	laravel.Run(laravel.Options{
		Drivers: []db.Driver{mysql.Driver},
		Middleware: func(m *laravel.Middleware, _ *config.Config) {
			m.Global = nil
			m.Web = nil
			m.API = nil
		},
		Routes: laravel.Routes{
			// Bare routes run outside the "web" and "api" middleware stacks.
			Bare: func(route *routing.Router, _ *config.Config) {
				route.Get("/json", showMessage)
				route.Get("/slow", showSlow)
				route.Get("/api/v1/chirps", listChirps)
				route.Get("/api/v1/chirps/{chirp}", showChirp)
				route.Get("/api/v1/query/chirps", listChirpRows)
				route.Get("/api/v1/query/chirps/{chirp}", showChirpRow)
			},
		},
	})
}
